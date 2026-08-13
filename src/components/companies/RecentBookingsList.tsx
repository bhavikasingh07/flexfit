"use client";

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/server/routers/_app";
import { trpc } from "@/lib/trpc";
import { formatDateTime } from "@/lib/format";

type CompanyData = inferRouterOutputs<AppRouter>["adminCompanies"]["getById"];
type RecentBooking = CompanyData["recentBookings"][number];

/**
 * Extracted from admin/companies/[id]/page.tsx (P1-8) — same markup and
 * behavior as before, just its own component with a typed `bookings` prop
 * instead of inline `any`.
 */
interface RecentBookingsListProps {
  bookings: RecentBooking[];
}

export function RecentBookingsList({ bookings }: RecentBookingsListProps) {
  return (
    <div className="space-y-3">
      <h2 className="font-medium">Recent Corporate Bookings</h2>
      {bookings.length > 0 ? (
        <div className="panel divide-y" style={{ borderColor: "var(--border)" }}>
          {bookings.map((booking) => (
            <div key={booking.id} className="p-3 text-sm space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-medium">{booking.className}</span>
                <span className={booking.status === "attended" ? "text-green-600" : undefined}>
                  {booking.status}
                </span>
              </div>
              <div className="muted">
                {booking.memberName} · {formatDateTime(booking.startsAt)}
              </div>
              <div className="muted">Credits used: {booking.creditsUsed}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="panel p-4 text-center muted">No bookings yet</div>
      )}
    </div>
  );
}
