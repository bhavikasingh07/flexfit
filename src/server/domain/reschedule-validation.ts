import { and, eq, sql } from "drizzle-orm";
import { bookings, classes, type Booking, type GymClass } from "@/db/schema";
import { hoursUntil } from "./booking-lifecycle";
import { FREE_RESCHEDULE_HOURS } from "./policies";
import type { db as AppDb } from "@/db";

/**
 * Shared validation for src/server/routers/reschedules.ts's `reschedule`
 * mutation and `validateReschedule` query, which previously duplicated
 * ~90% of the same checks in two independent implementations (see
 * documents/refactoring-candidates.md, reschedules.ts entry). Both
 * procedures call this; `reschedule` converts a failure into a thrown
 * TRPCError using the returned `code`, `validateReschedule` returns the
 * `reason` directly. Every check, order, and message is preserved exactly
 * as it existed in both original implementations.
 */

type Queryable = typeof AppDb | Parameters<Parameters<typeof AppDb.transaction>[0]>[0];

export type RescheduleValidationFailureCode = "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT";

export interface RescheduleValidationFailure {
  valid: false;
  code: RescheduleValidationFailureCode;
  reason: string;
}

export interface RescheduleValidationSuccess {
  valid: true;
  originalBooking: Booking;
  originalClass: GymClass;
  targetClass: GymClass;
  targetIsFull: boolean;
}

export type RescheduleValidation = RescheduleValidationSuccess | RescheduleValidationFailure;

function fail(code: RescheduleValidationFailureCode, reason: string): RescheduleValidationFailure {
  return { valid: false, code, reason };
}

export async function validateRescheduleRequest(
  db: Queryable,
  userId: number,
  fromBookingId: number,
  toClassId: number,
): Promise<RescheduleValidation> {
  const originalRow = await db
    .select({ booking: bookings, cls: classes })
    .from(bookings)
    .innerJoin(classes, eq(bookings.classId, classes.id))
    .where(eq(bookings.id, fromBookingId))
    .get();

  if (!originalRow) {
    return fail("NOT_FOUND", "Booking not found.");
  }

  const originalBooking = originalRow.booking;
  const originalClass = originalRow.cls;

  if (originalBooking.userId !== userId) {
    return fail("FORBIDDEN", "You cannot reschedule this booking.");
  }

  if (originalBooking.status !== "booked" && originalBooking.status !== "waitlisted") {
    return fail("BAD_REQUEST", "This booking is no longer active.");
  }

  const hoursBeforeOriginal = hoursUntil(originalClass.startsAt);
  if (hoursBeforeOriginal < FREE_RESCHEDULE_HOURS) {
    return fail(
      "BAD_REQUEST",
      `You can only reschedule up to ${FREE_RESCHEDULE_HOURS} hours before the class starts.`,
    );
  }

  const targetClass = await db.select().from(classes).where(eq(classes.id, toClassId)).get();

  if (!targetClass) {
    return fail("NOT_FOUND", "Target class not found.");
  }

  if (targetClass.name !== originalClass.name) {
    return fail("BAD_REQUEST", "You can only reschedule to a class with the same name.");
  }

  if (targetClass.id === originalClass.id) {
    return fail("BAD_REQUEST", "You are already booked for this class.");
  }

  if (hoursUntil(targetClass.startsAt) <= 0) {
    return fail("BAD_REQUEST", "This class has already started.");
  }

  if (targetClass.cancelled) {
    return fail("BAD_REQUEST", "This class has been cancelled.");
  }

  const existingBooking = await db
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.classId, targetClass.id),
        eq(bookings.userId, userId),
        sql`${bookings.status} in ('booked', 'waitlisted')`,
      ),
    )
    .get();

  if (existingBooking) {
    return fail("CONFLICT", "You already have an active booking for this class.");
  }

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)` })
    .from(bookings)
    .where(and(eq(bookings.classId, targetClass.id), eq(bookings.status, "booked")));

  const targetIsFull = Number(count) >= targetClass.capacity;

  return { valid: true, originalBooking, originalClass, targetClass, targetIsFull };
}
