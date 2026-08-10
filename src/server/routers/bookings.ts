import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { bookings, classes, memberships, checkins, users } from "@/db/schema";
import { router, protectedProcedure, staffProcedure } from "../trpc";
import { FREE_CANCELLATION_HOURS, UNLIMITED_CREDITS } from "../domain/policies";
import {
  assertClassIsBookable,
  resolveBookingOutcome,
  isCancellationRefundable,
  activeMembershipFor,
} from "../domain/booking-lifecycle";

// Re-exported for backwards compatibility with anything importing these
// from this router module directly (their canonical home is now
// ../domain/policies, alongside the corporate/reschedule equivalents —
// see documents/refactoring-candidates.md #1 and #10).
export { FREE_CANCELLATION_HOURS, UNLIMITED_CREDITS };

export const bookingsRouter = router({
  mine: protectedProcedure
    .input(z.object({ includePast: z.boolean().default(false) }).default({}))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: bookings.id,
          status: bookings.status,
          creditsUsed: bookings.creditsUsed,
          bookedAt: bookings.bookedAt,
          classId: classes.id,
          className: classes.name,
          room: classes.room,
          startsAt: classes.startsAt,
          durationMin: classes.durationMin,
          cancelled: classes.cancelled,
        })
        .from(bookings)
        .innerJoin(classes, eq(bookings.classId, classes.id))
        .where(eq(bookings.userId, ctx.user.id))
        .orderBy(asc(classes.startsAt));

      const now = new Date();
      return rows.filter((r) =>
        input.includePast ? true : new Date(r.startsAt) >= now,
      );
    }),

  book: protectedProcedure
    .input(z.object({ classId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Wrapped in a transaction: the capacity check (count booked seats)
      // and the resulting insert must be atomic, or two concurrent
      // requests could both read "not full" and both confirm, exceeding
      // capacity. SQLite serializes writer transactions, so this closes
      // that race without changing any single-request's outcome.
      return ctx.db.transaction(async (tx) => {
        const cls = await tx
          .select()
          .from(classes)
          .where(eq(classes.id, input.classId))
          .get();

        if (!cls) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Class not found." });
        }
        assertClassIsBookable(cls);

        const existing = await tx
          .select()
          .from(bookings)
          .where(
            and(
              eq(bookings.classId, cls.id),
              eq(bookings.userId, ctx.user.id),
              inArray(bookings.status, ["booked", "waitlisted"]),
            ),
          )
          .get();

        if (existing) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "You are already on the list for this class.",
          });
        }

        const membership = await activeMembershipFor(tx, ctx.user.id);
        if (!membership) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "An active membership is required to book classes.",
          });
        }

        const unlimited = membership.creditsRemaining >= UNLIMITED_CREDITS;
        if (!unlimited && membership.creditsRemaining < cls.creditCost) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Not enough class credits remaining.",
          });
        }

        const [{ count }] = await tx
          .select({ count: sql<number>`count(*)` })
          .from(bookings)
          .where(
            and(eq(bookings.classId, cls.id), eq(bookings.status, "booked")),
          );

        const { status, creditsUsed } = resolveBookingOutcome({
          capacity: cls.capacity,
          currentBookedCount: Number(count),
          creditCost: cls.creditCost,
        });

        const created = await tx
          .insert(bookings)
          .values({
            classId: cls.id,
            userId: ctx.user.id,
            membershipId: membership.id,
            status,
            creditsUsed,
          })
          .returning()
          .get();

        if (status === "booked" && !unlimited) {
          await tx
            .update(memberships)
            .set({ creditsRemaining: membership.creditsRemaining - cls.creditCost })
            .where(eq(memberships.id, membership.id));
        }

        return created;
      });
    }),

  cancel: protectedProcedure
    .input(z.object({ bookingId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Wrapped in a transaction: cancelling, refunding, and promoting the
      // next waitlisted booking must happen as one atomic unit, or a
      // concurrent cancellation on the same class could read a
      // pre-promotion state and promote the same waitlisted booking twice.
      return ctx.db.transaction(async (tx) => {
        const row = await tx
          .select({ booking: bookings, cls: classes })
          .from(bookings)
          .innerJoin(classes, eq(bookings.classId, classes.id))
          .where(eq(bookings.id, input.bookingId))
          .get();

        if (!row) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
        }

        const isOwner = row.booking.userId === ctx.user.id;
        const isStaff = ctx.user.role === "admin" || ctx.user.role === "trainer";
        if (!isOwner && !isStaff) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You cannot cancel this booking.",
          });
        }

        if (row.booking.status !== "booked" && row.booking.status !== "waitlisted") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This booking is no longer active.",
          });
        }

        const refundable = isCancellationRefundable({
          classStartsAt: row.cls.startsAt,
          creditsUsed: row.booking.creditsUsed,
          freeCancellationHours: FREE_CANCELLATION_HOURS,
        });

        await tx
          .update(bookings)
          .set({ status: "cancelled", cancelledAt: new Date().toISOString() })
          .where(eq(bookings.id, row.booking.id));

        if (refundable && row.booking.membershipId) {
          const ms = await tx
            .select()
            .from(memberships)
            .where(eq(memberships.id, row.booking.membershipId))
            .get();

          if (ms && ms.creditsRemaining < UNLIMITED_CREDITS) {
            await tx
              .update(memberships)
              .set({ creditsRemaining: ms.creditsRemaining + row.booking.creditsUsed })
              .where(eq(memberships.id, ms.id));
          }
        }

        // Freeing a confirmed spot promotes the member who has waited longest.
        if (row.booking.status === "booked") {
          const next = await tx
            .select()
            .from(bookings)
            .where(
              and(
                eq(bookings.classId, row.cls.id),
                eq(bookings.status, "waitlisted"),
              ),
            )
            .orderBy(asc(bookings.bookedAt))
            .get();

          if (next) {
            await tx
              .update(bookings)
              .set({ status: "booked", creditsUsed: row.cls.creditCost })
              .where(eq(bookings.id, next.id));

            if (next.membershipId) {
              const ms = await tx
                .select()
                .from(memberships)
                .where(eq(memberships.id, next.membershipId))
                .get();

              if (ms && ms.creditsRemaining < UNLIMITED_CREDITS) {
                await tx
                  .update(memberships)
                  .set({
                    creditsRemaining: Math.max(
                      0,
                      ms.creditsRemaining - row.cls.creditCost,
                    ),
                  })
                  .where(eq(memberships.id, ms.id));
              }
            }
          }
        }

        return { ok: true, refunded: refundable };
      });
    }),

  markAttended: staffProcedure
    .input(
      z.object({
        bookingId: z.number(),
        source: z.enum(["front_desk", "kiosk", "app"]).default("front_desk"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const booking = await ctx.db
        .select()
        .from(bookings)
        .where(eq(bookings.id, input.bookingId))
        .get();

      if (!booking) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
      }
      if (booking.status !== "booked") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only confirmed bookings can be checked in.",
        });
      }

      await ctx.db
        .update(bookings)
        .set({ status: "attended" })
        .where(eq(bookings.id, booking.id));

      await ctx.db.insert(checkins).values({
        userId: booking.userId,
        bookingId: booking.id,
        source: input.source,
      });

      return { ok: true };
    }),

  rosterFor: staffProcedure
    .input(z.object({ classId: z.number() }))
    .query(async ({ ctx, input }) => {
      return ctx.db
        .select({
          bookingId: bookings.id,
          status: bookings.status,
          memberId: users.id,
          memberName: users.name,
          memberEmail: users.email,
          bookedAt: bookings.bookedAt,
        })
        .from(bookings)
        .innerJoin(users, eq(bookings.userId, users.id))
        .where(eq(bookings.classId, input.classId))
        .orderBy(asc(bookings.bookedAt));
    }),

  upcomingForMember: staffProcedure
    .input(z.object({ userId: z.number(), hoursAhead: z.number().default(2) }))
    .query(async ({ ctx, input }) => {
      const now = new Date().toISOString();
      const futureTime = new Date(Date.now() + input.hoursAhead * 60 * 60 * 1000).toISOString();

      return ctx.db
        .select({
          bookingId: bookings.id,
          bookingStatus: bookings.status,
          classId: classes.id,
          className: classes.name,
          room: classes.room,
          startsAt: classes.startsAt,
          durationMin: classes.durationMin,
          capacity: classes.capacity,
          trainerId: classes.trainerId,
          trainerName: users.name,
        })
        .from(bookings)
        .innerJoin(classes, eq(bookings.classId, classes.id))
        .leftJoin(users, eq(classes.trainerId, users.id))
        .where(
          and(
            eq(bookings.userId, input.userId),
            eq(bookings.status, "booked"),
            sql`${classes.startsAt} >= ${now}`,
            sql`${classes.startsAt} <= ${futureTime}`,
            eq(classes.cancelled, false),
          ),
        )
        .orderBy(classes.startsAt);
    }),

  checkinCountFor: staffProcedure
    .input(z.object({ classId: z.number() }))
    .query(async ({ ctx, input }) => {
      const [result] = await ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(checkins)
        .innerJoin(bookings, eq(checkins.bookingId, bookings.id))
        .where(eq(bookings.classId, input.classId));

      return { count: Number(result?.count ?? 0) };
    }),

  waitlisted: protectedProcedure.query(async ({ ctx }) => {
    const waitlistedBookings = await ctx.db
      .select({
        bookingId: bookings.id,
        classId: classes.id,
        className: classes.name,
        room: classes.room,
        startsAt: classes.startsAt,
        durationMin: classes.durationMin,
        capacity: classes.capacity,
        bookedAt: bookings.bookedAt,
      })
      .from(bookings)
      .innerJoin(classes, eq(bookings.classId, classes.id))
      .where(
        and(
          eq(bookings.userId, ctx.user.id),
          eq(bookings.status, "waitlisted"),
        ),
      )
      .orderBy(asc(classes.startsAt));

    // For each waitlisted booking, calculate position in queue
    const result = await Promise.all(
      waitlistedBookings.map(async (wb) => {
        const [{ position }] = await ctx.db
          .select({ position: sql<number>`count(*)` })
          .from(bookings)
          .where(
            and(
              eq(bookings.classId, wb.classId),
              eq(bookings.status, "waitlisted"),
              sql`${bookings.bookedAt} < ${wb.bookedAt}`,
            ),
          );

        return {
          ...wb,
          position: Number(position) + 1, // +1 because we're counting those before us
        };
      }),
    );

    return result;
  }),
});

