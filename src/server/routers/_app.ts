import { router, mergeRouters } from "../trpc";
import { authRouter } from "./auth";
import { membersRouter } from "./members";
import { plansRouter } from "./plans";
import { classesRouter } from "./classes";
import { bookingsRouter } from "./bookings";
import { paymentsRouter } from "./payments";
import { adminDashboardRouter } from "./admin-dashboard";
import { adminAttendanceRouter } from "./admin-attendance";
import { adminReportsRouter } from "./admin-reports";
import { notificationsRouter } from "./notifications";
import { trainersRouter } from "./trainers";
import { corporateBookingsRouter } from "./corporate-bookings";
import { adminCompaniesRouter } from "./admin-companies";
import { reschedulesRouter } from "./reschedules";

export const appRouter = router({
  auth: authRouter,
  members: membersRouter,
  plans: plansRouter,
  classes: classesRouter,
  bookings: bookingsRouter,
  reschedules: reschedulesRouter,
  corporateBookings: corporateBookingsRouter,
  payments: paymentsRouter,
  // Split into three focused files (dashboard/attendance/reports) and
  // merged back into one flat namespace, so trpc.admin.* is unchanged for
  // the frontend — see documents/refactoring-candidates.md #8.
  admin: mergeRouters(adminDashboardRouter, adminAttendanceRouter, adminReportsRouter),
  adminCompanies: adminCompaniesRouter,
  notifications: notificationsRouter,
  trainers: trainersRouter,
});

export type AppRouter = typeof appRouter;
