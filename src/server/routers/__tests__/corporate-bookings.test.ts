import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { createTestDb, type TestDb } from "./test-db";
import { makeCaller } from "./test-caller";
import { makeUser, makeClass, makeCompany, linkCompanyMember, isoDaysFromNow, isoHoursFromNow } from "./fixtures";

/**
 * Characterization tests for src/server/routers/corporate-bookings.ts —
 * the parallel booking system that draws from a company's shared credit
 * pool instead of a personal membership. Written before P1-1's extraction
 * to pin the two documented divergences from the personal flow: a 24-hour
 * free-cancellation window (vs. 12h) and a company-wide credit pool (vs.
 * per-member credits). See documents/behavior-inventory.md ("CORPORATE").
 */

async function companyBalance(testDb: TestDb, companyId: number) {
  const row = await testDb.db.select().from(schema.companies).where(eq(schema.companies.id, companyId)).get();
  return row?.creditPoolBalance;
}

describe("corporateBookings.book", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("books successfully and debits the company's shared credit pool", async () => {
    const company = await makeCompany(testDb, { creditPoolBalance: 50 });
    const user = await makeUser(testDb);
    await linkCompanyMember(testDb, user.id, company.id);
    const cls = await makeClass(testDb, { capacity: 10, creditCost: 3 });

    const caller = makeCaller(testDb, user);
    const booking = await caller.corporateBookings.book({ classId: cls.id });

    expect(booking.status).toBe("booked");
    expect(booking.creditsUsed).toBe(3);
    expect(await companyBalance(testDb, company.id)).toBe(47);
  });

  it("rejects booking when the member is not linked to any company", async () => {
    const user = await makeUser(testDb);
    const cls = await makeClass(testDb);

    const caller = makeCaller(testDb, user);
    await expect(caller.corporateBookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("rejects booking when linked only to an inactive company", async () => {
    const company = await makeCompany(testDb, { active: false, creditPoolBalance: 50 });
    const user = await makeUser(testDb);
    await linkCompanyMember(testDb, user.id, company.id);
    const cls = await makeClass(testDb);

    const caller = makeCaller(testDb, user);
    await expect(caller.corporateBookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("rejects booking when the company pool has insufficient credits", async () => {
    const company = await makeCompany(testDb, { creditPoolBalance: 1 });
    const user = await makeUser(testDb);
    await linkCompanyMember(testDb, user.id, company.id);
    const cls = await makeClass(testDb, { creditCost: 2 });

    const caller = makeCaller(testDb, user);
    await expect(caller.corporateBookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("waitlists instead of booking once the class is full, without touching the pool", async () => {
    const cls = await makeClass(testDb, { capacity: 1, creditCost: 2 });
    // Capacity for corporate bookings is checked against the
    // corporateBookings table only (src/server/routers/corporate-bookings.ts,
    // book's isFull count) — a personal `bookings` row does NOT count
    // toward it, even for the same class. Filling with a personal booking
    // here would not reproduce fullness for this procedure; this is a real,
    // previously-undocumented behavioral finding, recorded in
    // documents/behavior-inventory.md and documents/refactoring-candidates.md #7.
    const filler = await makeUser(testDb);
    const fillerCompany = await makeCompany(testDb, { creditPoolBalance: 50 });
    await linkCompanyMember(testDb, filler.id, fillerCompany.id);
    await testDb.db.insert(schema.corporateBookings).values({
      classId: cls.id,
      userId: filler.id,
      companyId: fillerCompany.id,
      status: "booked",
      creditsUsed: 2,
    });

    const company = await makeCompany(testDb, { creditPoolBalance: 50 });
    const user = await makeUser(testDb);
    await linkCompanyMember(testDb, user.id, company.id);

    const caller = makeCaller(testDb, user);
    const booking = await caller.corporateBookings.book({ classId: cls.id });

    expect(booking.status).toBe("waitlisted");
    expect(booking.creditsUsed).toBe(0);
    expect(await companyBalance(testDb, company.id)).toBe(50);
  });

  it("does not count a personal (member) booking toward corporate capacity for the same class", async () => {
    // Documents a real, current behavior: personal bookings.book counts
    // bookings.status='booked' rows; corporateBookings.book counts
    // corporateBookings.status='booked' rows — two independent tallies
    // against the same classes.capacity value. A class with capacity=1 can
    // therefore end up with one confirmed personal booking AND one
    // confirmed corporate booking simultaneously. This is preserved
    // as-is per the task's behavior-preservation mandate — see
    // documents/refactoring-candidates.md #7 and documents/behavior-inventory.md.
    const cls = await makeClass(testDb, { capacity: 1, creditCost: 1 });

    const personalUser = await makeUser(testDb);
    await testDb.db.insert(schema.bookings).values({
      classId: cls.id,
      userId: personalUser.id,
      status: "booked",
      creditsUsed: 1,
    });

    const company = await makeCompany(testDb, { creditPoolBalance: 50 });
    const corporateUser = await makeUser(testDb);
    await linkCompanyMember(testDb, corporateUser.id, company.id);

    const caller = makeCaller(testDb, corporateUser);
    const booking = await caller.corporateBookings.book({ classId: cls.id });

    // Confirmed, not waitlisted — the personal booking did not count.
    expect(booking.status).toBe("booked");
  });
});

describe("corporateBookings.cancel", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("refunds the pool when cancelling well above the 24-hour window", async () => {
    const company = await makeCompany(testDb, { creditPoolBalance: 50 });
    const user = await makeUser(testDb);
    await linkCompanyMember(testDb, user.id, company.id);
    const cls = await makeClass(testDb, { creditCost: 3, capacity: 10, startsAt: isoHoursFromNow(25) });

    const caller = makeCaller(testDb, user);
    const booking = await caller.corporateBookings.book({ classId: cls.id });
    expect(await companyBalance(testDb, company.id)).toBe(47);

    const result = await caller.corporateBookings.cancel({ bookingId: booking.id });

    expect(result.refunded).toBe(true);
    expect(await companyBalance(testDb, company.id)).toBe(50);
  });

  it("does NOT refund between 12 and 24 hours (differs from the 12h personal window)", async () => {
    // This class starts 18h out — outside the personal 12h cutoff (would
    // refund for a member booking) but inside the corporate 24h cutoff
    // (must NOT refund here). This is the exact divergence documented in
    // documents/behavior-inventory.md ("CORPORATE") that P1-1's extraction
    // must preserve, not accidentally unify.
    const company = await makeCompany(testDb, { creditPoolBalance: 50 });
    const user = await makeUser(testDb);
    await linkCompanyMember(testDb, user.id, company.id);
    const cls = await makeClass(testDb, { creditCost: 3, capacity: 10, startsAt: isoHoursFromNow(18) });

    const caller = makeCaller(testDb, user);
    const booking = await caller.corporateBookings.book({ classId: cls.id });
    expect(await companyBalance(testDb, company.id)).toBe(47);

    const result = await caller.corporateBookings.cancel({ bookingId: booking.id });

    expect(result.refunded).toBe(false);
    expect(await companyBalance(testDb, company.id)).toBe(47);
  });

  it("promotes the oldest waitlisted corporate booking when a confirmed spot is freed", async () => {
    const cls = await makeClass(testDb, { capacity: 1, creditCost: 2, startsAt: isoDaysFromNow(2) });

    const companyA = await makeCompany(testDb, { creditPoolBalance: 50 });
    const userA = await makeUser(testDb, { email: "corpA@test.local" });
    await linkCompanyMember(testDb, userA.id, companyA.id);

    const companyB = await makeCompany(testDb, { creditPoolBalance: 50 });
    const userB = await makeUser(testDb, { email: "corpB@test.local" });
    await linkCompanyMember(testDb, userB.id, companyB.id);

    const callerA = makeCaller(testDb, userA);
    const callerB = makeCaller(testDb, userB);

    const bookingA = await callerA.corporateBookings.book({ classId: cls.id });
    expect(bookingA.status).toBe("booked");
    const bookingB = await callerB.corporateBookings.book({ classId: cls.id });
    expect(bookingB.status).toBe("waitlisted");
    expect(await companyBalance(testDb, companyB.id)).toBe(50); // not charged while waitlisted

    await callerA.corporateBookings.cancel({ bookingId: bookingA.id });

    const promoted = await testDb.db
      .select()
      .from(schema.corporateBookings)
      .where(eq(schema.corporateBookings.id, bookingB.id))
      .get();
    expect(promoted?.status).toBe("booked");
    expect(promoted?.creditsUsed).toBe(2);
    expect(await companyBalance(testDb, companyB.id)).toBe(48);
  });

  it("rejects cancellation by a caller who is neither the owner nor staff", async () => {
    const company = await makeCompany(testDb, { creditPoolBalance: 50 });
    const owner = await makeUser(testDb, { role: "member" });
    await linkCompanyMember(testDb, owner.id, company.id);
    const cls = await makeClass(testDb, { capacity: 10, startsAt: isoDaysFromNow(2) });

    const ownerCaller = makeCaller(testDb, owner);
    const booking = await ownerCaller.corporateBookings.book({ classId: cls.id });

    const stranger = await makeUser(testDb, { role: "member" });
    const strangerCaller = makeCaller(testDb, stranger);

    await expect(
      strangerCaller.corporateBookings.cancel({ bookingId: booking.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
