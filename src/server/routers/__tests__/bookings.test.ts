import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { createTestDb, type TestDb } from "./test-db";
import { makeCaller } from "./test-caller";
import {
  makeUser,
  makePlan,
  makeMembership,
  makeClass,
  makeBooking,
  isoDaysFromNow,
  isoHoursFromNow,
  dateOnlyDaysFromNow,
} from "./fixtures";

/**
 * Characterization tests for src/server/routers/bookings.ts, written against
 * the CURRENT (pre-refactor) implementation to pin down its exact behavior
 * before P1-1 extracts shared logic with corporate-bookings.ts. See
 * documents/behavior-inventory.md ("BOOKINGS") and
 * documents/testing-strategy.md §4 (P0 items 1-2) for the rules being
 * pinned here.
 */

async function membershipCredits(testDb: TestDb, membershipId: number) {
  const row = await testDb.db
    .select()
    .from(schema.memberships)
    .where(eq(schema.memberships.id, membershipId))
    .get();
  return row?.creditsRemaining;
}

describe("bookings.book", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("books successfully and deducts credits when membership has enough", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb, { classCredits: 10 });
    const membership = await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });
    const cls = await makeClass(testDb, { capacity: 10, creditCost: 2 });

    const caller = makeCaller(testDb, user);
    const booking = await caller.bookings.book({ classId: cls.id });

    expect(booking.status).toBe("booked");
    expect(booking.creditsUsed).toBe(2);
    expect(await membershipCredits(testDb, membership.id)).toBe(8);
  });

  it("rejects booking when credits are insufficient", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 1 });
    const cls = await makeClass(testDb, { creditCost: 2, capacity: 10 });

    const caller = makeCaller(testDb, user);
    await expect(caller.bookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("rejects booking when the member has no membership at all", async () => {
    const user = await makeUser(testDb);
    const cls = await makeClass(testDb);

    const caller = makeCaller(testDb, user);
    await expect(caller.bookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("treats an expired membership the same as having no membership", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, {
      status: "active",
      startDate: dateOnlyDaysFromNow(-60),
      endDate: dateOnlyDaysFromNow(-1),
      creditsRemaining: 10,
    });
    const cls = await makeClass(testDb);

    const caller = makeCaller(testDb, user);
    await expect(caller.bookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("rejects a second booking for a class the member is already booked/waitlisted on", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });
    const cls = await makeClass(testDb, { capacity: 10 });

    const caller = makeCaller(testDb, user);
    await caller.bookings.book({ classId: cls.id });

    await expect(caller.bookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("waitlists instead of booking once the class is full, without charging credits", async () => {
    const cls = await makeClass(testDb, { capacity: 1, creditCost: 3 });
    const filler = await makeUser(testDb);
    await makeBooking(testDb, {
      classId: cls.id,
      userId: filler.id,
      status: "booked",
      creditsUsed: 3,
    });

    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    const membership = await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });

    const caller = makeCaller(testDb, user);
    const booking = await caller.bookings.book({ classId: cls.id });

    expect(booking.status).toBe("waitlisted");
    expect(booking.creditsUsed).toBe(0);
    expect(await membershipCredits(testDb, membership.id)).toBe(10);
  });

  it("does not decrement credits for an unlimited (999) membership", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb, { classCredits: 999 });
    const membership = await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 999 });
    const cls = await makeClass(testDb, { creditCost: 5, capacity: 10 });

    const caller = makeCaller(testDb, user);
    const booking = await caller.bookings.book({ classId: cls.id });

    expect(booking.status).toBe("booked");
    // The booking row still records the class's real cost even though the
    // membership itself is never debited for unlimited plans.
    expect(booking.creditsUsed).toBe(5);
    expect(await membershipCredits(testDb, membership.id)).toBe(999);
  });

  it("rejects booking a cancelled class", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });
    const cls = await makeClass(testDb, { cancelled: true });

    const caller = makeCaller(testDb, user);
    await expect(caller.bookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("rejects booking a class that has already started", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });
    const cls = await makeClass(testDb, { startsAt: isoHoursFromNow(-1) });

    const caller = makeCaller(testDb, user);
    await expect(caller.bookings.book({ classId: cls.id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});

describe("bookings.cancel", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("refunds credits when cancelling well above the 12-hour free-cancellation window", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    const membership = await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });
    // Comfortably clear of the 12h boundary — hoursUntil() is evaluated at
    // cancel-time, and real wall-clock time elapses between fixture setup
    // and the cancel call, so sitting exactly on the boundary is flaky.
    const cls = await makeClass(testDb, { startsAt: isoHoursFromNow(13), creditCost: 2, capacity: 10 });

    const caller = makeCaller(testDb, user);
    const booking = await caller.bookings.book({ classId: cls.id });
    expect(await membershipCredits(testDb, membership.id)).toBe(8);

    const result = await caller.bookings.cancel({ bookingId: booking.id });

    expect(result.refunded).toBe(true);
    expect(await membershipCredits(testDb, membership.id)).toBe(10);
  });

  it("does not refund credits when cancelling inside the 12-hour window", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    const membership = await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });
    const cls = await makeClass(testDb, { startsAt: isoHoursFromNow(6), creditCost: 2, capacity: 10 });

    const caller = makeCaller(testDb, user);
    const booking = await caller.bookings.book({ classId: cls.id });
    expect(await membershipCredits(testDb, membership.id)).toBe(8);

    const result = await caller.bookings.cancel({ bookingId: booking.id });

    expect(result.refunded).toBe(false);
    expect(await membershipCredits(testDb, membership.id)).toBe(8);
  });

  it("never refunds a waitlisted booking, regardless of timing", async () => {
    const cls = await makeClass(testDb, { capacity: 1, creditCost: 2, startsAt: isoDaysFromNow(5) });
    const filler = await makeUser(testDb);
    await makeBooking(testDb, { classId: cls.id, userId: filler.id, status: "booked", creditsUsed: 2 });

    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    const membership = await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });
    const caller = makeCaller(testDb, user);

    const booking = await caller.bookings.book({ classId: cls.id });
    expect(booking.status).toBe("waitlisted");

    const result = await caller.bookings.cancel({ bookingId: booking.id });
    expect(result.refunded).toBe(false);
    expect(await membershipCredits(testDb, membership.id)).toBe(10); // was never charged
  });

  it("promotes the oldest waitlisted booking when a confirmed spot is freed", async () => {
    const cls = await makeClass(testDb, { capacity: 1, creditCost: 2, startsAt: isoDaysFromNow(2) });

    const userA = await makeUser(testDb, { email: "a@test.local" });
    const planA = await makePlan(testDb);
    await makeMembership(testDb, userA.id, planA.id, { creditsRemaining: 10 });

    const userB = await makeUser(testDb, { email: "b@test.local" });
    const planB = await makePlan(testDb);
    const membershipB = await makeMembership(testDb, userB.id, planB.id, { creditsRemaining: 10 });

    const callerA = makeCaller(testDb, userA);
    const callerB = makeCaller(testDb, userB);

    const bookingA = await callerA.bookings.book({ classId: cls.id });
    expect(bookingA.status).toBe("booked");

    const bookingB = await callerB.bookings.book({ classId: cls.id });
    expect(bookingB.status).toBe("waitlisted");

    await callerA.bookings.cancel({ bookingId: bookingA.id });

    const promoted = await testDb.db
      .select()
      .from(schema.bookings)
      .where(eq(schema.bookings.id, bookingB.id))
      .get();
    expect(promoted?.status).toBe("booked");
    expect(promoted?.creditsUsed).toBe(2);
    expect(await membershipCredits(testDb, membershipB.id)).toBe(8);
  });

  it("does not promote anyone when the cancelled booking was itself waitlisted", async () => {
    const cls = await makeClass(testDb, { capacity: 1, creditCost: 1, startsAt: isoDaysFromNow(2) });

    const owner = await makeUser(testDb, { email: "owner@test.local" });
    const ownerPlan = await makePlan(testDb);
    await makeMembership(testDb, owner.id, ownerPlan.id, { creditsRemaining: 10 });

    const waitB = await makeUser(testDb, { email: "waitb@test.local" });
    const planB = await makePlan(testDb);
    await makeMembership(testDb, waitB.id, planB.id, { creditsRemaining: 10 });

    const waitC = await makeUser(testDb, { email: "waitc@test.local" });
    const planC = await makePlan(testDb);
    await makeMembership(testDb, waitC.id, planC.id, { creditsRemaining: 10 });

    const callerOwner = makeCaller(testDb, owner);
    const callerB = makeCaller(testDb, waitB);
    const callerC = makeCaller(testDb, waitC);

    const bookingOwner = await callerOwner.bookings.book({ classId: cls.id });
    expect(bookingOwner.status).toBe("booked");
    const bookingB = await callerB.bookings.book({ classId: cls.id });
    expect(bookingB.status).toBe("waitlisted");
    const bookingC = await callerC.bookings.book({ classId: cls.id });
    expect(bookingC.status).toBe("waitlisted");

    // Cancel B's own waitlisted spot — this must not promote C.
    await callerB.bookings.cancel({ bookingId: bookingB.id });

    const stillWaiting = await testDb.db
      .select()
      .from(schema.bookings)
      .where(eq(schema.bookings.id, bookingC.id))
      .get();
    expect(stillWaiting?.status).toBe("waitlisted");

    const ownerStillBooked = await testDb.db
      .select()
      .from(schema.bookings)
      .where(eq(schema.bookings.id, bookingOwner.id))
      .get();
    expect(ownerStillBooked?.status).toBe("booked");
  });

  it("rejects cancellation by a caller who is neither the owner nor staff", async () => {
    const owner = await makeUser(testDb, { role: "member" });
    const plan = await makePlan(testDb);
    await makeMembership(testDb, owner.id, plan.id, { creditsRemaining: 10 });
    const cls = await makeClass(testDb, { capacity: 10, startsAt: isoDaysFromNow(2) });

    const ownerCaller = makeCaller(testDb, owner);
    const booking = await ownerCaller.bookings.book({ classId: cls.id });

    const stranger = await makeUser(testDb, { role: "member" });
    const strangerCaller = makeCaller(testDb, stranger);

    await expect(
      strangerCaller.bookings.cancel({ bookingId: booking.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("allows staff to cancel another member's booking", async () => {
    const owner = await makeUser(testDb, { role: "member" });
    const plan = await makePlan(testDb);
    await makeMembership(testDb, owner.id, plan.id, { creditsRemaining: 10 });
    const cls = await makeClass(testDb, { capacity: 10, startsAt: isoDaysFromNow(2) });

    const ownerCaller = makeCaller(testDb, owner);
    const booking = await ownerCaller.bookings.book({ classId: cls.id });

    const admin = await makeUser(testDb, { role: "admin" });
    const adminCaller = makeCaller(testDb, admin);

    const result = await adminCaller.bookings.cancel({ bookingId: booking.id });
    expect(result.ok).toBe(true);
  });

  it("rejects cancelling a booking that is already cancelled", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });
    const cls = await makeClass(testDb, { capacity: 10, startsAt: isoDaysFromNow(2) });

    const caller = makeCaller(testDb, user);
    const booking = await caller.bookings.book({ classId: cls.id });
    await caller.bookings.cancel({ bookingId: booking.id });

    await expect(caller.bookings.cancel({ bookingId: booking.id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
