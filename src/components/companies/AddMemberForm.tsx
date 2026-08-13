"use client";

import { useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/server/routers/_app";
import { trpc } from "@/lib/trpc";

type MemberSearchResult = inferRouterOutputs<AppRouter>["members"]["search"][number];

/**
 * Extracted from admin/companies/[id]/page.tsx (P1-8) — same markup and
 * behavior as before, just its own component with typed props (search
 * results and the already-linked member list) instead of inline `any`.
 */
interface AddMemberFormProps {
  companyId: number;
  linkedMemberIds: number[];
  onSuccess: () => void;
  onCancel: () => void;
}

export function AddMemberForm({ companyId, linkedMemberIds, onSuccess, onCancel }: AddMemberFormProps) {
  const [memberQuery, setMemberQuery] = useState("");
  const { data: memberSearchData } = trpc.members.search.useQuery(
    { q: memberQuery },
    { enabled: memberQuery.length > 2 },
  );

  const linkMutation = trpc.adminCompanies.linkMember.useMutation({
    onSuccess: () => {
      setMemberQuery("");
      onSuccess();
    },
  });

  const handleLinkMember = (userId: number) => {
    linkMutation.mutate({ companyId, userId });
  };

  const unlinkedResults: MemberSearchResult[] = (memberSearchData || []).filter(
    (user) => !linkedMemberIds.includes(user.id),
  );

  return (
    <div className="panel p-4 space-y-3">
      <div>
        <label className="block text-sm font-medium mb-2">Search Members</label>
        <input
          type="text"
          value={memberQuery}
          onChange={(e) => setMemberQuery(e.target.value)}
          className="w-full px-3 py-2 border rounded"
          style={{ borderColor: "var(--border)" }}
          placeholder="Search by name or email (3+ chars)"
          disabled={linkMutation.isPending}
        />
      </div>

      {unlinkedResults.length > 0 && (
        <div className="space-y-2 max-h-64 overflow-y-auto">
          {unlinkedResults.map((user) => (
            <div
              key={user.id}
              className="flex items-center justify-between p-2 border rounded"
              style={{ borderColor: "var(--border)" }}
            >
              <div className="flex-1">
                <div className="font-medium text-sm">{user.name}</div>
                <div className="text-xs muted">{user.email}</div>
              </div>
              <button
                onClick={() => handleLinkMember(user.id)}
                className="btn btn-sm"
                disabled={linkMutation.isPending}
              >
                Add
              </button>
            </div>
          ))}
        </div>
      )}

      <button
        type="button"
        className="btn-outline"
        onClick={() => {
          setMemberQuery("");
          onCancel();
        }}
        disabled={linkMutation.isPending}
      >
        Done
      </button>
    </div>
  );
}
