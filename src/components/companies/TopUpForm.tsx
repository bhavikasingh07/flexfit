"use client";

import { useState } from "react";
import { trpc } from "@/lib/trpc";

/**
 * Extracted from admin/companies/[id]/page.tsx (P1-8) — same markup and
 * behavior as before, just its own component with typed props instead of
 * inline `any`.
 */
interface TopUpFormProps {
  companyId: number;
  onSuccess: () => void;
  onCancel: () => void;
}

export function TopUpForm({ companyId, onSuccess, onCancel }: TopUpFormProps) {
  const [topUpAmount, setTopUpAmount] = useState("");

  const topUpMutation = trpc.adminCompanies.topUp.useMutation({
    onSuccess: () => {
      setTopUpAmount("");
      onSuccess();
    },
  });

  const handleTopUp = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseInt(topUpAmount);
    if (amount > 0) {
      topUpMutation.mutate({ id: companyId, amount });
    }
  };

  return (
    <div className="panel p-4">
      <form onSubmit={handleTopUp} className="space-y-3">
        <div>
          <label className="block text-sm font-medium mb-2">Top Up Amount</label>
          <input
            type="number"
            value={topUpAmount}
            onChange={(e) => setTopUpAmount(e.target.value)}
            className="w-full px-3 py-2 border rounded"
            style={{ borderColor: "var(--border)" }}
            placeholder="Number of credits"
            disabled={topUpMutation.isPending}
            min="1"
          />
        </div>
        <div className="flex gap-2">
          <button
            type="submit"
            className="btn"
            disabled={topUpMutation.isPending || !topUpAmount}
          >
            {topUpMutation.isPending ? "Processing..." : "Top Up"}
          </button>
          <button
            type="button"
            className="btn-outline"
            onClick={onCancel}
            disabled={topUpMutation.isPending}
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
