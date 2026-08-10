import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  corporateBookings,
  classes,
  companies,
  companyMembers,
  checkins,
  users,
} from "@/db/schema";
import { router, protectedProcedure, staffProcedure } from "../trpc";
import { CORPORATE_FREE_CANCELLATION_HOURS } from "../domain/policies";
import {
  assertClassIsBookable,
  resolveBookingOutcome,
  isCancellationRefundable,
} from "../domain/booking-lifecycle";

// Re-exported for backwards compatibility — canonical home is now
// ../domain/policies (see documents/refactoring-candidates.md #1 and #10).
export { CORPORATE_FREE_CANCELLATION_HOURS };

async function getCompanyForMember(
  // Accepts either the top-level db handle or a transaction handle from
  // db.transaction(async (tx) => ...) — both expose the same
  // select/insert/update/delete query-building API used here.
  db: typeof import("@/db").db | Parameters<Parameters<typeof import("@/db").db.transaction>[0]>[0],
  userId: number,
) {
  return db
    .select()
    .from(companyMembers)
    .innerJoin(companies, eq(companyMembers.companyId, companies.id))
    .where(
      and(
        eq(companyMembers.userId, userId),
        eq(companies.active, true),
      ),
    )
    .get();
}

export const corporateBookingsRouter = router({
  mine: protectedProcedure
    .input(z.object({ includePast: z.boolean().default(false) }).default({}))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: corporateBookings.id,
          status: corporateBookings.status,
          creditsUsed: corporateBookings.creditsUsed,
          bookedAt: corporateBookings.bookedAt,
          classId: classes.id,
          className: classes.name,
          room: classes.room,
          startsAt: classes.startsAt,
          durationMin: classes.durationMin,
          cancelled: classes.cancelled,
          companyName: companies.name,
        })
        .from(corporateBookings)
        .innerJoin(classes, eq(corporateBookings.classId, classes.id))
        .innerJoin(companies, eq(corporateBookings.companyId, companies.id))
        .where(eq(corporateBookings.userId, ctx.user.id))
        .orderBy(asc(classes.startsAt));

      const now = new Date();
      return rows.filter((r) =>
        input.includePast ? true : new Date(r.startsAt) >= now,
      );
    }),

  book: protectedProcedure
    .input(z.object({ classId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // See bookings.book's equivalent comment: atomic to close the
      // capacity-check race between concurrent requests.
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
          .from(corporateBookings)
          .where(
            and(
              eq(corporateBookings.classId, cls.id),
              eq(corporateBookings.userId, ctx.user.id),
              inArray(corporateBookings.status, ["booked", "waitlisted"]),
            ),
          )
          .get();

        if (existing) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "You are already on the list for this class.",
          });
        }

        const companyRow = await getCompanyForMember(tx, ctx.user.id);
        if (!companyRow) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You are not linked to an active company.",
          });
        }

        const company = companyRow.companies;
        if (company.creditPoolBalance < cls.creditCost) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Your company does not have enough credits.",
          });
        }

        const [{ count }] = await tx
          .select({ count: sql<number>`count(*)` })
          .from(corporateBookings)
          .where(
            and(
              eq(corporateBookings.classId, cls.id),
              eq(corporateBookings.status, "booked"),
            ),
          );

        const { status, creditsUsed } = resolveBookingOutcome({
          capacity: cls.capacity,
          currentBookedCount: Number(count),
          creditCost: cls.creditCost,
        });

        const created = await tx
          .insert(corporateBookings)
          .values({
            classId: cls.id,
            userId: ctx.user.id,
            companyId: company.id,
            status,
            creditsUsed,
          })
          .returning()
          .get();

        if (status === "booked") {
          await tx
            .update(companies)
            .set({
              creditPoolBalance: company.creditPoolBalance - cls.creditCost,
            })
            .where(eq(companies.id, company.id));
        }

        return created;
      });
    }),

  cancel: protectedProcedure
    .input(z.object({ bookingId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // See bookings.cancel's equivalent comment: atomic so a concurrent
      // cancellation on the same class can't promote the same waitlisted
      // booking twice.
      return ctx.db.transaction(async (tx) => {
        const row = await tx
          .select({ booking: corporateBookings, cls: classes })
          .from(corporateBookings)
          .innerJoin(classes, eq(corporateBookings.classId, classes.id))
          .where(eq(corporateBookings.id, input.bookingId))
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
          freeCancellationHours: CORPORATE_FREE_CANCELLATION_HOURS,
        });

        await tx
          .update(corporateBookings)
          .set({ status: "cancelled", cancelledAt: new Date().toISOString() })
          .where(eq(corporateBookings.id, row.booking.id));

        if (refundable) {
          const company = await tx
            .select()
            .from(companies)
            .where(eq(companies.id, row.booking.companyId))
            .get();

          if (company) {
            await tx
              .update(companies)
              .set({
                creditPoolBalance:
                  company.creditPoolBalance + row.booking.creditsUsed,
              })
              .where(eq(companies.id, company.id));
          }
        }

        // Freeing a confirmed spot promotes the member who has waited longest.
        if (row.booking.status === "booked") {
          const next = await tx
            .select()
            .from(corporateBookings)
            .where(
              and(
                eq(corporateBookings.classId, row.cls.id),
                eq(corporateBookings.status, "waitlisted"),
              ),
            )
            .orderBy(asc(corporateBookings.bookedAt))
            .get();

          if (next) {
            await tx
              .update(corporateBookings)
              .set({ status: "booked", creditsUsed: row.cls.creditCost })
              .where(eq(corporateBookings.id, next.id));

            const company = await tx
              .select()
              .from(companies)
              .where(eq(companies.id, next.companyId))
              .get();

            if (company && company.creditPoolBalance >= row.cls.creditCost) {
              await tx
                .update(companies)
                .set({
                  creditPoolBalance: Math.max(
                    0,
                    company.creditPoolBalance - row.cls.creditCost,
                  ),
                })
                .where(eq(companies.id, company.id));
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
        .from(corporateBookings)
        .where(eq(corporateBookings.id, input.bookingId))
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
        .update(corporateBookings)
        .set({ status: "attended" })
        .where(eq(corporateBookings.id, booking.id));

      await ctx.db.insert(checkins).values({
        userId: booking.userId,
        bookingId: null,
      });

      return { ok: true };
    }),

  rosterFor: staffProcedure
    .input(z.object({ classId: z.number() }))
    .query(async ({ ctx, input }) => {
      const bookingRows = await ctx.db
        .select({
          bookingId: corporateBookings.id,
          status: corporateBookings.status,
          memberId: users.id,
          memberName: users.name,
          memberEmail: users.email,
          bookedAt: corporateBookings.bookedAt,
          companyName: companies.name,
        })
        .from(corporateBookings)
        .innerJoin(users, eq(corporateBookings.userId, users.id))
        .innerJoin(companies, eq(corporateBookings.companyId, companies.id))
        .where(eq(corporateBookings.classId, input.classId))
        .orderBy(asc(corporateBookings.bookedAt));

      return bookingRows;
    }),
});
