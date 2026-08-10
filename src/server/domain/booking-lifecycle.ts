import { TRPCError } from "@trpc/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { memberships } from "@/db/schema";
import type { db as AppDb } from "@/db";

/**
 * Accepts either the top-level db handle or a transaction handle from
 * db.transaction(async (tx) => ...) — both support the same
 * select/insert/update/delete query-building API used here.
 */
type Queryable = typeof AppDb | Parameters<Parameters<typeof AppDb.transaction>[0]>[0];

/**
 * Shared decision logic for the booking lifecycle, extracted from
 * src/server/routers/bookings.ts and src/server/routers/corporate-bookings.ts,
 * which independently implemented ~70% identical rules (see
 * documents/refactoring-candidates.md #1).
 *
 * Scope note: only the genuinely identical, table-agnostic decision points
 * are extracted here (class bookability, waitlist-vs-booked outcome,
 * cancellation refund-window eligibility, and the personal-membership
 * lookup that bookings.ts and reschedules.ts had copy-pasted verbatim).
 *
 * The waitlist-promotion credit-adjustment step is deliberately NOT
 * extracted, even though its shape looks similar between the personal and
 * corporate flows: personal promotion always deducts (clamped at zero)
 * unless the membership is unlimited, while corporate promotion skips the
 * deduction entirely if the company pool balance is insufficient. These are
 * different edge-case behaviors, not the same rule expressed on different
 * tables, so unifying them risked silently changing one flow's behavior.
 * See documents/refactoring-decisions.md for the full reasoning.
 */

export function hoursUntil(iso: string, now: Date = new Date()): number {
  return (new Date(iso).getTime() - now.getTime()) / 36e5;
}

export interface BookableClass {
  cancelled: boolean;
  startsAt: string;
}

/** Throws if a class can no longer be booked (or rescheduled into). */
export function assertClassIsBookable(cls: BookableClass): void {
  if (cls.cancelled) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This class has been cancelled.",
    });
  }
  if (hoursUntil(cls.startsAt) <= 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This class has already started.",
    });
  }
}

export interface CapacityStatus {
  spotsLeft: number;
  full: boolean;
}

/**
 * Given a class's capacity and its current confirmed-booking count, decide
 * how many spots remain and whether it's full. Pure post-processing of
 * already-fetched numbers — does not decide *how* bookedCount is counted
 * (see documents/refactoring-candidates.md #7: there are multiple
 * legitimate, intentionally different definitions of "booked count" across
 * the app — live capacity vs. historical utilisation vs. the personal/
 * corporate split — this function only unifies the arithmetic once a count
 * has already been produced by whichever definition applies).
 */
export function computeCapacityStatus(capacity: number, bookedCount: number): CapacityStatus {
  return {
    spotsLeft: Math.max(0, capacity - bookedCount),
    full: bookedCount >= capacity,
  };
}

export interface BookingOutcomeInput {
  capacity: number;
  currentBookedCount: number;
  creditCost: number;
}

export interface BookingOutcome {
  status: "booked" | "waitlisted";
  creditsUsed: number;
}

/** Decides whether a new booking is confirmed or waitlisted, and what it should charge. */
export function resolveBookingOutcome(input: BookingOutcomeInput): BookingOutcome {
  const { full } = computeCapacityStatus(input.capacity, input.currentBookedCount);
  return {
    status: full ? "waitlisted" : "booked",
    creditsUsed: full ? 0 : input.creditCost,
  };
}

export interface CancellationRefundInput {
  classStartsAt: string;
  creditsUsed: number;
  freeCancellationHours: number;
}

/** Whether cancelling now falls inside the free-cancellation window and had a real credit cost. */
export function isCancellationRefundable(input: CancellationRefundInput): boolean {
  return (
    hoursUntil(input.classStartsAt) >= input.freeCancellationHours && input.creditsUsed > 0
  );
}

/**
 * The caller's current active, non-expired personal membership (most
 * recent by end date), or undefined if they don't have one. Identical
 * query previously duplicated in bookings.ts and reschedules.ts.
 */
export async function activeMembershipFor(db: Queryable, userId: number) {
  const today = new Date().toISOString().slice(0, 10);
  return db
    .select()
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
        sql`${memberships.endDate} >= ${today}`,
      ),
    )
    .orderBy(desc(memberships.endDate))
    .get();
}
