# Refactoring Plan — FlexFit Studio

This is a sequencing plan, not an implementation. Nothing here has been executed. Every item maps
back to a candidate documented in `refactoring-candidates.md`, with evidence in
`behavior-inventory.md`/`baseline.md`. The plan deliberately avoids a big-bang rewrite — each item
is independently shippable and independently revertible.

**Overall sequencing principle:** characterization tests before any behavior-bearing change (see
`testing-strategy.md`); structural-only changes (no behavior implication) can proceed without new
tests, verified instead by `tsc --noEmit` and manual smoke-check, since TypeScript already catches
call-site breakage for pure reorganization.

## Implementation status

Updated live during the implementation phase. See `documents/refactoring-decisions.md` for the
reasoning behind each completed item and `documents/final-verification.md` for end-to-end
verification once implementation concludes.

| Item | Status |
|---|---|
| P0-1: Fix `auth.me` passwordHash leak | ✅ Done |
| P0-2: Fix Schedule/RescheduleModal unstable query-key | ✅ Done |
| P0-3: Booking/cancellation characterization tests | ✅ Done (37 tests) |
| P1-1: Extract shared booking domain logic | ✅ Done (scope narrowed — see decisions log) |
| P1-2: Transaction safety | ✅ Done (4 core procedures; 2 lower-risk ones noted, not wrapped) |
| P1-3: `trainerProcedure` middleware | ✅ Done (kept trainer-only; see decisions log) |
| P1-4: Unify capacity counting | ✅ Done — plus found a real pre-existing bug in `admin.classUtilisation` (always reports 0%), documented not fixed |
| P1-5: Split `admin.ts` God router | ✅ Done |
| P1-6: Shared `RequireRole` frontend component | ✅ Done (scoped to the 3 pages with real duplication) |
| P1-7: Deduplicate reschedule validation | ✅ Done |
| P1-8: Frontend component extraction | ✅ Done |
| P2: Optional cleanup | ✅ Reviewed — all three original P2 items were already addressed as part of P1-6/P1-7/P1-8; no further low-risk, high-value candidates identified for this pass |

---

## P0 — Critical correctness / security / architecture issues

### P0-1: Fix `auth.me` passwordHash leak

- **Current structure:** `src/server/routers/auth.ts:18` returns `ctx.user` (the full `users` row)
  unmodified.
- **Target structure:** a shared `sanitizeUser()` helper strips `passwordHash`; `auth.me` and
  `members.byId` both use it.
- **Files to modify:** `src/server/routers/auth.ts`, `src/server/routers/members.ts`
- **Files to create:** one small helper module, e.g. `src/server/domain/users.ts`
  (function only — no new abstraction layer beyond this single function)
- **Responsibilities moved:** "what is safe to send to the client" moves from being an
  implicit, per-call-site convention to an explicit, named, single-source-of-truth function.
- **Dependency direction:** routers depend on the new helper; the helper depends only on the
  `User` type from `src/db/schema.ts`. No new circular or backward dependency introduced.
- **Expected benefit:** closes a real, currently-live information-disclosure gap.
- **Behavior risk:** low. No frontend code reads `passwordHash` from `auth.me`'s result
  (confirmed by grep during discovery). The *shape* of `auth.me`'s response narrows (one field
  removed) but nothing currently depends on that field being present.
- **Tests required:** a router-level test asserting `auth.me`'s response for a logged-in user does
  not contain a `passwordHash` key (see `testing-strategy.md` §7 for the harness pattern).
- **Rollback strategy:** single-commit revert; no data migration involved, no schema change.

### P0-2: Fix the Schedule / RescheduleModal unstable query-key defect

- **Current structure:** `src/app/schedule/page.tsx:9-11` and
  `src/components/reschedule-modal.tsx:30-37` both compute `new Date().toISOString()` inline as
  part of the `useQuery` input, recomputing it every render.
- **Target structure:** the timestamp is captured once per mount (`useState(() => new
  Date().toISOString())` or equivalent) and reused across renders, so the query's cache key is
  stable.
- **Files to modify:** `src/app/schedule/page.tsx`, `src/components/reschedule-modal.tsx`
- **Files to create:** none — this does not warrant a new shared hook/abstraction; it's a
  one-line-per-call-site fix, and there are only two call sites.
- **Responsibilities moved:** none — this is a correctness fix within the existing component, not
  a restructuring.
- **Dependency direction:** unchanged.
- **Expected benefit:** the Schedule page (and reschedule modal) will actually load and display
  data, and stop issuing an unbounded stream of redundant requests.
- **Behavior risk:** very low. The *intended* behavior ("classes from roughly now onward") is
  unchanged; only *when* "now" is captured changes, from every render to once per mount — which
  is what a "current schedule" page's intent already implies.
- **Tests required:** none strictly necessary for the fix itself (it's a frontend rendering
  concern outside the router-testing strategy), but the manual browser verification in
  `baseline.md` §10 item 2 should be performed as the acceptance check.
- **Rollback strategy:** single-commit revert; purely client-side, no data or API contract change.

### P0-3: Wrap multi-step booking/cancellation writes in a database transaction

- **Current structure:** `bookings.cancel`, `corporateBookings.cancel`, `bookings.book` each
  perform 2-4 sequential, unwrapped `SELECT`/`UPDATE`/`INSERT` calls (see
  `database-notes.md` §8) with no transaction boundary — a race condition under concurrent
  requests against the same class/membership.
- **Target structure:** each multi-step write wrapped in `db.transaction(async (tx) => {...})`
  (Drizzle supports this against the same `@libsql/client` connection already in use — no new
  dependency).
- **Files to modify:** `src/server/routers/bookings.ts`, `src/server/routers/corporate-bookings.ts`
- **Files to create:** none.
- **Responsibilities moved:** none — same logic, now atomic.
- **Dependency direction:** unchanged.
- **Expected benefit:** eliminates a real (if currently unobserved, low-traffic) race-condition
  class — e.g. two concurrent cancellations on the same class both attempting to promote the same
  waitlisted booking.
- **Behavior risk:** low-medium. Wrapping in a transaction should not change any single-request
  outcome, but must be tested against the exact same scenarios as P1-1 below to confirm no
  ordering/error-handling change slips in (e.g. a thrown `TRPCError` mid-transaction must still
  roll back cleanly rather than partially commit).
- **Tests required:** the P0 booking/cancellation tests from `testing-strategy.md` §4, plus one
  concurrency-shaped test if practical (two simulated concurrent cancellations against the same
  class, asserting only one promotion occurs).
- **Rollback strategy:** single-commit revert per router file; no data migration.

*Why P0-3 is P0 and not P1:* unlike the maintainability-only items below, an unhandled partial
failure mid-cancellation (e.g. the refund `UPDATE` succeeding but the promotion `UPDATE` throwing)
can currently leave the database in a genuinely inconsistent state (credits refunded, but the
class still shows a phantom waitlisted booking, or vice versa) — this is a correctness gap, not
just a style concern, even though it has not been observed to manifest with the current
single-process, low-concurrency seed/demo usage.

---

## P1 — High-value maintainability improvements, low-to-moderate risk

### P1-1: Extract shared booking/waitlist/cancellation domain logic (personal + corporate)

- **Current structure:** `bookings.ts` and `corporate-bookings.ts` independently implement
  `book`/`cancel`/`markAttended`, ~70% structurally identical; `hoursUntil()` duplicated 3×,
  `activeMembershipFor()` duplicated 2× (see `refactoring-candidates.md` #1).
- **Target structure:** a parameterized domain module,
  e.g. `src/server/domain/booking-lifecycle.ts`, exporting pure/near-pure functions taking a
  small credit-source adapter (`getBalance`, `debit`, `credit`) and the applicable
  free-cancellation-hours constant; both routers become thin callers.
- **Files to modify:** `src/server/routers/bookings.ts`, `src/server/routers/corporate-bookings.ts`
- **Files to create:** `src/server/domain/booking-lifecycle.ts` (and, once this exists,
  `src/server/domain/policies.ts` for the four named constants per
  `refactoring-candidates.md` #10 — created *with* this change, not before, per that
  candidate's explicit sequencing note)
- **Responsibilities moved:** eligibility/capacity/refund/promotion decision logic moves from
  inline router code to the domain module; routers retain only input validation (`.input()` Zod),
  authorization (`protectedProcedure`/`staffProcedure`), and the final Drizzle read/write calls
  the domain module's decisions dictate.
- **Dependency direction:** routers depend on the domain module; the domain module depends on
  Drizzle's schema types but not on tRPC (`initTRPC`, `TRPCError` can still be thrown from the
  domain layer if that's the simplest error-signaling mechanism, or it can return a discriminated
  result type consumed by the router — this specific choice should be recorded in
  `refactoring-decisions.md` when made).
- **Expected benefit:** the two known-divergent constants (12h vs 24h) become explicit parameters
  instead of implicit duplicated-but-different code; any future rule change applies once.
- **Behavior risk:** medium — the two flows have real, deliberate divergences (e.g. corporate
  `markAttended`'s `checkins.bookingId: null` vs. member's real ID) that must be preserved, not
  accidentally unified. This is exactly why P0-level characterization tests must exist first.
- **Tests required:** full P0/P1 booking + corporate-booking suites from `testing-strategy.md` §4,
  run against the *original* code first, then unchanged against the refactored code.
- **Rollback strategy:** the two router files can be reverted independently of each other and of
  the domain module (git revert per file), since both currently work standalone.

### P1-2: Add a `trainerProcedure` middleware

- **Current structure:** four manual identical role checks in `src/server/routers/trainers.ts`.
- **Target structure:** `trainerProcedure` added to `src/server/trpc.ts` alongside
  `staffProcedure`/`adminProcedure`; the four `trainers.ts` procedures switch to it.
- **Files to modify:** `src/server/trpc.ts`, `src/server/routers/trainers.ts`
- **Files to create:** none.
- **Responsibilities moved:** role-check moves from procedure-body to procedure-tier, consistent
  with the existing pattern for staff/admin.
- **Dependency direction:** unchanged (routers already depend on `trpc.ts` for their procedure
  builders).
- **Expected benefit:** removes duplication; makes future trainer-only procedures safe-by-default
  (using the tier is the path of least resistance, unlike remembering to paste a check).
- **Behavior risk:** very low — mechanical, same rejection behavior and error code.
- **Tests required:** confirm all four procedures still reject non-trainer callers identically.
- **Rollback strategy:** single-commit revert.

### P1-3: Add a shared `RequireRole` frontend wrapper

- **Current structure:** the `if (user?.role !== "X") return <p>Access denied...</p>;` idiom is
  copy-pasted (with wording drift) across `kiosk/page.tsx`, `admin/attendance/page.tsx`,
  `trainer/schedule/page.tsx`, and is *absent* from `admin/reports/page.tsx`,
  `admin/companies/page.tsx`, `admin/companies/[id]/page.tsx`, `admin/announcements/page.tsx`
  (see `frontend-map.md`, "Repeated role-gate pattern").
- **Target structure:** one `<RequireRole role="admin">{children}</RequireRole>` (or
  `role={["admin","trainer"]}`) component in `src/components/`, used consistently across all
  role-gated pages.
- **Files to modify:** all 7 pages listed above.
- **Files to create:** `src/components/RequireRole.tsx`
- **Responsibilities moved:** presentational role-gating consolidated into one component; actual
  security enforcement remains server-side (`staffProcedure`/`adminProcedure`) and is unaffected —
  this change only makes the *client-side UX* consistent, it changes nothing about the actual
  authorization boundary.
- **Dependency direction:** pages depend on the new component; the component depends on
  `trpc.auth.me`.
- **Expected benefit:** consistent UX for non-staff users hitting any admin/trainer/kiosk URL
  directly; one place to change the "access denied" copy or add a redirect-to-login behavior later.
- **Behavior risk:** low — must preserve each page's current post-check content exactly; the
  4 pages that currently have *no* client-side gate will visibly change from "an error surfaces
  from the failed query" to "a friendly access-denied message," which is an improvement but is
  technically a UI behavior change worth calling out explicitly in the PR description when this
  ships (not silent).
- **Tests required:** none automated (frontend, no test infra proposed for this phase); manual
  click-through of all 7 pages as both an authorized and unauthorized role.
- **Rollback strategy:** revert per page independently; the shared component has no server-side
  footprint to roll back.

### P1-4: Split `admin.ts` by report category

- **Current structure:** one 269-line file, 9 unrelated read-only procedures.
- **Target structure:** `admin-stats.ts`, `admin-revenue.ts`, `admin-attendance.ts` (or similar
  grouping), re-merged under the same `admin` tRPC namespace in `_app.ts`.
- **Files to modify:** `src/server/routers/_app.ts`
- **Files to create:** the 2-3 split router files; `admin.ts` removed once its contents are
  redistributed.
- **Responsibilities moved:** none — pure file reorganization, zero logic change.
- **Dependency direction:** unchanged.
- **Expected benefit:** easier navigation as the reporting surface grows.
- **Behavior risk:** effectively none — `tsc --noEmit` will immediately catch any call-site
  breakage, and tRPC's router-merge preserves every `trpc.admin.*` call path unchanged.
- **Tests required:** none beyond typecheck; optionally the P2 admin smoke tests from
  `testing-strategy.md` §4 item 9, if written by this point.
- **Rollback strategy:** trivial — revert the file moves, no logic touched.

### P1-5: Extract the two "how full is a class" concepts explicitly

- **Current structure:** three independent inline implementations with two different status
  filters (`refactoring-candidates.md` #7).
- **Target structure:** two named, shared query helpers (`liveCapacityCount`,
  `historicalUtilisationCount`), each call site mapped to whichever one reproduces its *current*
  filter exactly.
- **Files to modify:** `src/server/routers/classes.ts`, `src/server/routers/admin.ts`,
  `src/server/routers/bookings.ts`
- **Files to create:** a small shared query-helpers module, likely alongside P1-1's domain module
  or in `src/server/domain/classes.ts`.
- **Responsibilities moved:** capacity-counting logic centralized; the divergence between "live"
  and "historical" counting becomes a named, intentional distinction.
- **Dependency direction:** the three routers depend on the new helper module.
- **Expected benefit:** removes ambiguity about whether the current divergence is a bug or a
  feature (it becomes an explicit, documented feature).
- **Behavior risk:** low, contingent on exact per-call-site mapping being verified against seed
  data (see `refactoring-candidates.md` #7's verification strategy).
- **Tests required:** byte-identical output check against current inline subqueries per call site.
- **Rollback strategy:** revert per router file independently.

---

## P2 — Nice-to-have structural improvements

### P2-1: Decompose `admin/companies/[id]/page.tsx`

- **Current structure:** 255-line page, 4 mutations, 4 toggle states, 3 UI regions, `any`-typed
  row callbacks (`refactoring-candidates.md` #9).
- **Target structure:** `CreditPoolPanel`, `LinkedMembersPanel`, `RecentBookingsPanel` as sibling
  components under `src/components/companies/`, typed via `inferRouterOutputs<AppRouter>`.
- **Files to modify:** `src/app/admin/companies/[id]/page.tsx`
- **Files to create:** the 3 panel components.
- **Responsibilities moved:** presentational sub-concerns split out; the page becomes a thin
  composition of the three panels plus the top-level query.
- **Dependency direction:** page depends on the 3 new components; components depend on
  `AppRouter`'s inferred types, not on the page.
- **Expected benefit:** each flow independently readable/extendable; removes 3 `any` usages.
- **Behavior risk:** low — pure presentational extraction.
- **Tests required:** manual visual/behavioral comparison; `tsc --noEmit`.
- **Rollback strategy:** single-commit revert.

### P2-2: Extract `TrainerSchedulePage`'s `ClassCard` and reduce its per-row query fan-out

- **Current structure:** `ClassCard` defined locally inside `trainer/schedule/page.tsx`, issuing 2
  extra tRPC queries per rendered row.
- **Target structure:** extract to `src/components/`, and consider whether
  `trainers.upcomingClasses` could return roster/check-in counts inline (a server-side join)
  instead of N client-side fan-out queries — this second part is a genuine design choice, not a
  mechanical extraction, and should be scoped as its own decision (see
  `refactoring-decisions.md` template) if pursued.
- **Files to modify:** `src/app/trainer/schedule/page.tsx`
- **Files to create:** `src/components/ClassCard.tsx` (component-only step);
  `trainers.upcomingClasses`'s server-side shape change is a separate, optional follow-up.
- **Responsibilities moved:** component extraction only in the first step; query consolidation
  (if pursued) moves aggregation from N client requests to one server-side join.
- **Dependency direction:** unchanged for the extraction step.
- **Expected benefit:** readability (extraction); reduced request volume at scale (consolidation,
  if pursued).
- **Behavior risk:** very low for extraction; low-medium for query consolidation (changes the
  server response shape, so `TrainerSchedulePage` must be updated in lockstep).
- **Tests required:** manual visual comparison for extraction; a response-shape assertion if
  consolidation is pursued.
- **Rollback strategy:** revert independently; the two steps (extraction vs. consolidation) are
  separately revertible if done as separate commits.

**Status: extraction step IMPLEMENTED (P1-8).** Query consolidation deliberately **not**
pursued — it's a genuine server-response-shape design choice (changing what
`trainers.upcomingClasses` returns), not a mechanical refactor, and remains available as a future,
separately-scoped improvement.

### P2-3: Duplicate `reschedules.validateReschedule` logic vs. `reschedules.reschedule`

- **Current structure:** two ~90%-identical validation implementations
  (`refactoring-candidates.md`, `reschedules.ts` entry).
- **Target structure:** shared validation function returning a discriminated result, used by both
  the mutation and the read-only pre-check.
- **Files to modify:** `src/server/routers/reschedules.ts`
- **Files to create:** none necessarily — could be a local function in the same file if not
  needed elsewhere.
- **Responsibilities moved:** validation logic deduplicated within the file.
- **Dependency direction:** unchanged.
- **Expected benefit:** one implementation to keep correct instead of two.
- **Behavior risk:** low, contingent on first confirming `validateReschedule` actually has a live
  frontend consumer (flagged as unconfirmed in `behavior-inventory.md` — if it turns out to be
  dead code, the correct P2 action may be deletion instead of deduplication; this must be
  confirmed before deciding which).
- **Tests required:** the P1 reschedule test suite from `testing-strategy.md` §4 item 5, run
  against both entry points.
- **Rollback strategy:** single-commit revert.

**Status: IMPLEMENTED — done as part of P1-7, ahead of the P2 pass.** `validateReschedule` was
confirmed to have no frontend consumer (grepped), but was kept (not deleted) per the task's
"confirm before altering an API contract" instruction, and deduplicated via
`src/server/domain/reschedule-validation.ts`. See the P1-7 entry in
`documents/refactoring-decisions.md` for full detail.

---

## Explicitly deferred / not planned

- **Database schema changes** (indexes, cascade behavior, timestamp normalization, dead enum
  values) — documented as possible future improvements in `database-notes.md` §10, intentionally
  excluded from this plan per the task's instruction to prefer application-level refactoring
  and avoid schema changes in the main effort.
- **`bookings.markAttended` server-side eligibility enforcement** (`refactoring-candidates.md`
  #6) — this is a genuine behavior change (not currently enforced), so it cannot be scheduled as
  a refactor item at all until a product decision is made; listed here so it isn't silently
  forgotten, not because it's scheduled.
- **Introducing ESLint, a CI pipeline, or an E2E testing framework** — all plausible future value,
  none required by this task's scope, and each would be a new-dependency decision requiring its
  own justification per the dependency policy. Not part of this plan.
