/**
 * Deduplicates the "Access denied" rendering pattern that was repeated
 * (with minor wording differences) across kiosk/page.tsx,
 * admin/attendance/page.tsx, and trainer/schedule/page.tsx — see
 * documents/frontend-map.md ("Repeated role-gate pattern") and
 * documents/refactoring-candidates.md.
 *
 * This is purely presentational: it takes the already-fetched `user` as a
 * prop rather than querying auth.me itself, so it adds no new data
 * fetching and changes no page's query behavior. It does NOT replace
 * server-side authorization — every procedure these pages call remains
 * independently gated by staffProcedure/adminProcedure/trainerProcedure
 * (src/server/trpc.ts), which is the real security boundary. This
 * component only controls what an unauthorized visitor sees.
 */
interface RequireRoleProps {
  user: { role: string } | null | undefined;
  role: string | string[];
  message?: string;
  children: React.ReactNode;
}

export function RequireRole({ user, role, message, children }: RequireRoleProps) {
  const allowedRoles = Array.isArray(role) ? role : [role];
  const isAllowed = !!user && allowedRoles.includes(user.role);

  if (!isAllowed) {
    return <p className="muted">{message ?? "Access denied."}</p>;
  }

  return <>{children}</>;
}
