import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { createTestDb, type TestDb } from "./test-db";
import { makeCaller } from "./test-caller";
import { makeUser, makePlan, makeMembership, makeClass, makeBooking, isoDaysFromNow, isoHoursFromNow } from "./fixtures";

/**
 * Characterization tests for src/server/routers/reschedules.ts. See
 * documents/behavior-inventory.md ("RESCHEDULING") for the rules pinned here:
 * a 4-hour cutoff (FREE_RESCHEDULE_HOURS), a same-class-name requirement on
 * the destination, and credits carried over from the original booking
 * without being recharged.
 */

async function bookingStatus(testDb: TestDb, bookingId: number) {
  const row = await testDb.db.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId)).get();
  return row?.status;
}

async function membershipCredits(testDb: TestDb, membershipId: number) {
  const row = await testDb.db.select().from(schema.memberships).where(eq(schema.memberships.id, membershipId)).get();
  return row?.creditsRemaining;
}

describe("reschedules.reschedule", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("moves the booking to another instance of the same class and carries over credits without recharging", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    const membership = await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });

    const fromClass = await makeClass(testDb, {
      name: "Sunrise Yoga",
      creditCost: 2,
      capacity: 10,
      startsAt: isoDaysFromNow(3),
    });
    const toClass = await makeClass(testDb, {
      name: "Sunrise Yoga",
      creditCost: 2,
      capacity: 10,
      startsAt: isoDaysFromNow(4),
    });

    const caller = makeCaller(testDb, user);
    const original = await caller.bookings.book({ classId: fromClass.id });
    expect(await membershipCredits(testDb, membership.id)).toBe(8);

    const result = await caller.reschedules.reschedule({
      fromBookingId: original.id,
      toClassId: toClass.id,
    });

    expect(result.ok).toBe(true);
    expect(result.newStatus).toBe("booked");
    expect(await bookingStatus(testDb, original.id)).toBe("cancelled");

    const newBooking = await testDb.db
      .select()
      .from(schema.bookings)
      .where(eq(schema.bookings.id, result.newBooking.id))
      .get();
    expect(newBooking?.classId).toBe(toClass.id);
    expect(newBooking?.status).toBe("booked");
    expect(newBooking?.creditsUsed).toBe(2); // carried over, not recharged

    // Credits were spent once at the original booking; rescheduling must not charge again.
    expect(await membershipCredits(testDb, membership.id)).toBe(8);
  });

  it("rejects rescheduling inside the 4-hour cutoff", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });

    const fromClass = await makeClass(testDb, {
      name: "HIIT Circuit",
      capacity: 10,
      startsAt: isoHoursFromNow(2), // under the 4h cutoff
    });
    const toClass = await makeClass(testDb, {
      name: "HIIT Circuit",
      capacity: 10,
      startsAt: isoDaysFromNow(3),
    });

    const caller = makeCaller(testDb, user);
    const original = await caller.bookings.book({ classId: fromClass.id });

    await expect(
      caller.reschedules.reschedule({ fromBookingId: original.id, toClassId: toClass.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("rejects rescheduling to a class with a different name", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });

    const fromClass = await makeClass(testDb, {
      name: "Spin 45",
      capacity: 10,
      startsAt: isoDaysFromNow(2),
    });
    const toClass = await makeClass(testDb, {
      name: "Boxing Fundamentals", // different name
      capacity: 10,
      startsAt: isoDaysFromNow(3),
    });

    const caller = makeCaller(testDb, user);
    const original = await caller.bookings.book({ classId: fromClass.id });

    await expect(
      caller.reschedules.reschedule({ fromBookingId: original.id, toClassId: toClass.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("rejects rescheduling to a cancelled destination class", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });

    const fromClass = await makeClass(testDb, { name: "Power Vinyasa", capacity: 10, startsAt: isoDaysFromNow(2) });
    const toClass = await makeClass(testDb, {
      name: "Power Vinyasa",
      capacity: 10,
      startsAt: isoDaysFromNow(3),
      cancelled: true,
    });

    const caller = makeCaller(testDb, user);
    const original = await caller.bookings.book({ classId: fromClass.id });

    await expect(
      caller.reschedules.reschedule({ fromBookingId: original.id, toClassId: toClass.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("waitlists the rescheduled booking if the destination class is full", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });

    const fromClass = await makeClass(testDb, { name: "Advanced Spin", capacity: 10, startsAt: isoDaysFromNow(2) });
    const toClass = await makeClass(testDb, {
      name: "Advanced Spin",
      capacity: 1,
      startsAt: isoDaysFromNow(3),
      creditCost: 2,
    });
    const filler = await makeUser(testDb);
    await makeBooking(testDb, { classId: toClass.id, userId: filler.id, status: "booked", creditsUsed: 2 });

    const caller = makeCaller(testDb, user);
    const original = await caller.bookings.book({ classId: fromClass.id });

    const result = await caller.reschedules.reschedule({
      fromBookingId: original.id,
      toClassId: toClass.id,
    });

    expect(result.newStatus).toBe("waitlisted");
  });

  it("rejects rescheduling someone else's booking", async () => {
    const owner = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, owner.id, plan.id, { creditsRemaining: 10 });

    const fromClass = await makeClass(testDb, { name: "Mobility & Recovery", capacity: 10, startsAt: isoDaysFromNow(2) });
    const toClass = await makeClass(testDb, { name: "Mobility & Recovery", capacity: 10, startsAt: isoDaysFromNow(3) });

    const ownerCaller = makeCaller(testDb, owner);
    const original = await ownerCaller.bookings.book({ classId: fromClass.id });

    const stranger = await makeUser(testDb);
    const strangerCaller = makeCaller(testDb, stranger);

    await expect(
      strangerCaller.reschedules.reschedule({ fromBookingId: original.id, toClassId: toClass.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("reschedules.validateReschedule", () => {
  // Regression coverage for P1-7: this read-only query now shares
  // validateRescheduleRequest with the reschedule mutation
  // (src/server/domain/reschedule-validation.ts). These tests confirm the
  // query's own response shape ({valid, reason} / {valid, targetIsFull})
  // is preserved even though the underlying checks are no longer
  // independently implemented.
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("returns valid:true with targetIsFull for an eligible reschedule", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });

    const fromClass = await makeClass(testDb, { name: "Sunrise Yoga", capacity: 10, startsAt: isoDaysFromNow(3) });
    const toClass = await makeClass(testDb, { name: "Sunrise Yoga", capacity: 10, startsAt: isoDaysFromNow(4) });

    const caller = makeCaller(testDb, user);
    const original = await caller.bookings.book({ classId: fromClass.id });

    const result = await caller.reschedules.validateReschedule({
      fromBookingId: original.id,
      toClassId: toClass.id,
    });

    expect(result).toEqual({ valid: true, targetIsFull: false });
  });

  it("returns valid:false with a reason, matching the mutation's rejection, for the 4-hour cutoff", async () => {
    const user = await makeUser(testDb);
    const plan = await makePlan(testDb);
    await makeMembership(testDb, user.id, plan.id, { creditsRemaining: 10 });

    const fromClass = await makeClass(testDb, { name: "HIIT Circuit", capacity: 10, startsAt: isoHoursFromNow(2) });
    const toClass = await makeClass(testDb, { name: "HIIT Circuit", capacity: 10, startsAt: isoDaysFromNow(3) });

    const caller = makeCaller(testDb, user);
    const original = await caller.bookings.book({ classId: fromClass.id });

    const result = await caller.reschedules.validateReschedule({
      fromBookingId: original.id,
      toClassId: toClass.id,
    });

    expect(result.valid).toBe(false);
    expect((result as { reason: string }).reason).toBe(
      "You can only reschedule up to 4 hours before the class starts.",
    );

    // The mutation, given the exact same inputs, must reject for the same reason.
    await expect(
      caller.reschedules.reschedule({ fromBookingId: original.id, toClassId: toClass.id }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "You can only reschedule up to 4 hours before the class starts.",
    });
  });

  it("returns valid:false without throwing for a booking that does not exist", async () => {
    const user = await makeUser(testDb);
    const caller = makeCaller(testDb, user);

    const result = await caller.reschedules.validateReschedule({
      fromBookingId: 999999,
      toClassId: 1,
    });

    expect(result).toEqual({ valid: false, reason: "Booking not found." });
  });
});
