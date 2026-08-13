"use client";

import { trpc } from "@/lib/trpc";
import { formatDateTime } from "@/lib/format";

/**
 * Extracted from trainer/schedule/page.tsx (P1-8) — a single class row
 * showing roster/check-in counts, unchanged in behavior or markup. Still
 * issues its own two per-row queries (rosterFor, checkinCountFor); folding
 * those into a single server-side response is a separate, larger change
 * (documents/frontend-map.md flags the N-query fan-out but doesn't
 * mandate fixing it here) not attempted in this pass.
 */
interface ClassCardProps {
  classId: number;
  className: string;
  startsAt: string;
  room: string;
  durationMin: number;
  cancelled: boolean;
}

export function ClassCard({ classId, className, startsAt, room, durationMin, cancelled }: ClassCardProps) {
  const { data: roster, isLoading: rosterLoading } = trpc.bookings.rosterFor.useQuery({ classId });
  const { data: checkinData, isLoading: checkinLoading } = trpc.bookings.checkinCountFor.useQuery({ classId });

  const bookedCount = roster?.filter((r) => r.status === "booked" || r.status === "attended").length || 0;
  const checkins = checkinData?.count || 0;

  return (
    <div className="p-3 text-sm">
      <div className="flex items-center justify-between">
        <div>
          <div className="font-medium">{className}</div>
          <div className="muted mt-1 text-xs">
            {formatDateTime(startsAt)} · {room} · {durationMin} min
          </div>
          {!rosterLoading && !checkinLoading && (
            <div className="muted mt-2 text-xs">
              📊 {bookedCount} booked · ✓ {checkins} checked in
            </div>
          )}
          {cancelled && (
            <div className="mt-1 rounded px-2 py-1 text-xs" style={{ background: "#7f1d1d", color: "#fca5a5" }}>
              Cancelled
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
