"use client";

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/server/routers/_app";
import { trpc } from "@/lib/trpc";

type CompanyData = inferRouterOutputs<AppRouter>["adminCompanies"]["getById"];
type LinkedMember = CompanyData["members"][number];

/**
 * Extracted from admin/companies/[id]/page.tsx (P1-8) — same markup and
 * behavior as before, just its own component with a typed `members` prop
 * (derived from adminCompanies.getById's inferred query type) instead of
 * inline `any`.
 */
interface LinkedMembersListProps {
  members: LinkedMember[];
  onUnlinked: () => void;
}

export function LinkedMembersList({ members, onUnlinked }: LinkedMembersListProps) {
  const unlinkMutation = trpc.adminCompanies.unlinkMember.useMutation({
    onSuccess: onUnlinked,
  });

  return (
    <div className="space-y-3">
      <h2 className="font-medium">Linked Members ({members.length})</h2>
      {members.length > 0 ? (
        <div className="panel divide-y" style={{ borderColor: "var(--border)" }}>
          {members.map((member) => (
            <div key={member.id} className="flex items-center gap-4 p-3">
              <div className="flex-1">
                <div className="font-medium text-sm">{member.name}</div>
                <div className="text-xs muted">{member.email}</div>
              </div>
              <button
                onClick={() => unlinkMutation.mutate({ companyMemberId: member.companyMemberId })}
                className="btn-outline btn-sm text-red-600"
                disabled={unlinkMutation.isPending}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="panel p-4 text-center muted">No members linked yet</div>
      )}
    </div>
  );
}
