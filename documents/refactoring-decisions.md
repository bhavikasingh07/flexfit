# Refactoring Decisions — FlexFit Studio

This log records decisions made **during the discovery phase itself** (how to investigate safely,
what not to touch, how to classify ambiguous findings) using the required decision template. It
will continue to be used during implementation to record each P0/P1/P2 decision as it's actually
made — this initial set covers discovery-phase methodology decisions only, since no implementation
has occurred yet.

---

## Implementation-phase decisions

**Decision:** Fix the `auth.me` `passwordHash` leak by introducing one shared `sanitizeUser()`
helper, used by both `auth.me` and `members.byId`.

**Context:** Discovery (`refactoring-candidates.md` #2) confirmed `auth.me`
(`src/server/routers/auth.ts:18`) returned the full `users` row, including `passwordHash`, on
every authenticated page load. `members.byId` (`src/server/routers/members.ts`) already stripped
`passwordHash` via an inline destructure, proving the omission in `auth.ts` was accidental, not
deliberate.

**Options:**
1. Fix `auth.ts` only, inline (`const { passwordHash, ...safe } = ctx.user; return safe;`),
   leaving `members.ts`'s independent inline destructure as-is.
2. Introduce one shared `sanitizeUser()` helper and use it in both places, removing the
   duplicate inline logic in `members.ts` at the same time.

**Chosen approach:** Option 2 — created `src/server/domain/users.ts` exporting
`sanitizeUser(user: User): PublicUser` (an `Omit<User, "passwordHash">`), used it in
`auth.ts:18` and replaced `members.ts`'s inline destructure with a call to the same helper.

**Reason:** Two independent implementations of "how to make a user row safe to return" is exactly
how this bug happened in the first place — one call site had the safeguard, the other didn't.
Centralizing it removes the possibility of a third call site forgetting it in the future, and
this is also the first, smallest piece of the `src/server/domain/` layer that P1-1 will build out
further, so it establishes the directory's convention early.

**Trade-offs:** None meaningful — this is a pure narrowing of one query's response shape with an
extra one-file indirection.

**Behavior impact:** `auth.me`'s response body no longer contains a `passwordHash` field.
Confirmed via grep that no frontend code reads it. No other field changed. `members.byId`'s
response shape is byte-identical to before (same fields, same values), just produced via the
shared helper instead of an inline destructure.

**Tests:** `src/server/routers/__tests__/auth.test.ts` — three tests: `auth.me` returns `null`
when signed out, `auth.me`'s response has no `passwordHash` key when signed in, and every field
the frontend actually consumes (`id`, `email`, `name`, `phone`, `role`, `active`) is still
present. All three pass against a temp copy of the real schema (see
`src/server/routers/__tests__/test-db.ts`). Additionally verified live against the running dev
server: logged in as `rahul.k@example.com`, confirmed `auth.me`'s raw JSON response no longer
contains `passwordHash`, confirmed `members.profile` (the dashboard's query) still returns the
correct membership/booking summary, and confirmed `auth.logout` still deletes the session
(`auth.me` returns `null` immediately after logout).

**Rollback:** `git revert` the single commit; no schema or data changes involved.

---

**Decision:** Stabilize the `classes.list` query input by capturing the "now" timestamp once
per meaningful UI event (page mount for Schedule, modal-open for RescheduleModal), not once
globally and not on every render.

**Context:** Discovery (`baseline.md` §8, `refactoring-candidates.md` #5) root-caused the
"stuck on Loading schedule..." defect to `new Date().toISOString()` being computed inline as
`useQuery`'s input on every render in `src/app/schedule/page.tsx:9-11` and
`src/components/reschedule-modal.tsx:30-37`, producing a new TanStack Query cache key every
render and a self-sustaining refetch loop.

**Options:**
1. Hardcode a fixed date (rejected immediately — explicitly forbidden by the implementation
   instructions, and wrong: the feature's whole point is "classes from now onward").
2. Module-level constant computed at import time (rejected — "now" would be frozen at server
   startup / first bundle evaluation, not at the time a given user visits the page; also awkward
   since it conflates all users' sessions).
3. `useState(() => new Date().toISOString())` for the Schedule page, capturing "now" exactly
   once when the page mounts.
4. For the modal specifically: the same plain `useState` initializer — but `RescheduleModal` is
   always mounted (rendered unconditionally by `DashboardPage`, visibility controlled by the
   `isOpen` prop, not by mount/unmount), so a mount-time `useState` would freeze "now" at
   dashboard-load time and go stale every time the modal is reopened later in a long session.
5. For the modal: `useMemo(() => new Date().toISOString(), [isOpen])`, recomputing only when
   `isOpen` flips, so each *opening* of the modal gets a fresh timestamp, stable for as long as
   it stays open.

**Chosen approach:** Option 3 for `src/app/schedule/page.tsx`, option 5 for
`src/components/reschedule-modal.tsx`.

**Reason:** Both preserve the feature's intended meaning ("classes from roughly now onward")
while making the query input's *value* — not just its object reference — stable across
re-renders, which is what TanStack Query's cache key derivation actually requires. The
modal-specific choice (option 5 over option 4) matters because the modal is a long-lived,
always-mounted component reused across many open/close cycles in one dashboard session; a
mount-time-only capture would silently reintroduce a (much milder, but real) staleness issue —
reopening the modal hours into a session would still request "classes from when the dashboard
first loaded" rather than "classes from now."

**Trade-offs:** Neither change introduces global state or a shared module; each is scoped to its
own component, matching the instruction not to introduce unnecessary global state. The Schedule
page's `from` value is now fixed for the lifetime of that page view — if a user leaves the tab
open for many hours, `from` will drift further into the past relative to true "now," but this
was already implicitly true in spirit (the page never re-fetches with a newer "from" on its own
even in the original code, since the original bug's loop was accidental instability, not a
deliberate polling design) and does not change what classes are shown (a fixed lower bound on
`startsAt` can only ever include classes it already included, never incorrectly exclude a
newly-added one before the user's next navigation/refetch trigger).

**Behavior impact:** `classes.list`'s input shape, the API contract, ordering, and filtering are
completely unchanged — only *when* the `from` value is computed changed (once per mount/open
instead of every render). Loading/error/success states are unchanged in meaning; the fix's whole
point is that the success state is now actually reachable and stays reached.

**Tests:** No new automated test was added for this specific fix. A DOM/component-rendering test
would be the direct regression guard for "does this query key stay stable across re-renders," but
that requires a DOM testing library (jsdom/happy-dom) or React Testing Library, none of which are
currently dependencies — introducing one was judged out of scope per the dependency policy and
`documents/testing-strategy.md` §6, which already flagged this exact tradeoff during discovery.
Verification instead relied on: (a) the guaranteed, documented semantics of `useState`'s lazy
initializer (runs exactly once per component instance) and `useMemo`'s dependency array (recomputes
only when a listed dependency changes) — not empirical behavior subject to doubt, but React's core
contract; (b) confirming `tsc --noEmit` passes; (c) fetching `/schedule`'s server-rendered HTML
directly and confirming a normal 200 response with the expected pre-hydration loading markup and
no error overlay, proving the change didn't introduce a server-side crash. **Full browser
DevTools Network-tab confirmation (opening `/schedule` and observing that request volume
stabilizes at one request instead of climbing continuously) was not performed in this environment
and remains a recommended manual verification step** — consistent with what was already flagged
as unverified in `baseline.md` §10 during discovery, not a new gap introduced now.

**Rollback:** `git revert` the single commit; purely client-side, no API or data contract change.

---

**Decision:** Write characterization tests for `bookings`, `reschedules`, and
`corporate-bookings` against the *current* implementation before starting P1-1's extraction, and
fix a test's fixture (not the application) when a test's assumption about "how full is a class"
turned out to be wrong.

**Context:** `refactoring-plan.md` P0-3 requires characterization tests as a prerequisite for the
higher-risk P1-1 extraction. Writing the corporate-bookings full-class test initially assumed
personal and corporate bookings share one capacity count for the same class; the test failed
(a corporate booking succeeded as `"booked"` instead of waitlisting) because that assumption was
wrong — `corporateBookings.book`'s fullness check only ever counts `corporateBookings` rows (see
`src/server/routers/corporate-bookings.ts:131-141`).

**Options:**
1. "Fix" the application so personal and corporate bookings share one capacity count, since that
   seems like the more obviously-correct behavior for a real gym's physical capacity.
2. Fix the test's fixture to match the application's actual, current behavior, and document the
   finding rather than silently correcting it.

**Chosen approach:** Option 2.

**Reason:** The task's non-negotiable rule is explicit: do not change booking or corporate
booking semantics, and characterization tests exist specifically to *pin down* current behavior,
not to *improve* it opportunistically the moment something looks questionable. Whether shared
capacity is the "right" design is a genuine product question (maybe corporate seats are meant to
be a separate allocation on purpose) that this task is not positioned to answer unilaterally —
exactly the same reasoning already applied to the kiosk-eligibility finding during discovery.

**Trade-offs:** The current app's actual capacity ceiling for a class can be one seat higher than
`classes.capacity` implies, if both a personal and a corporate booking confirm against it. This
is now documented, not hidden, but it is not fixed.

**Behavior impact:** None — no application code changed as a result of this finding.

**Tests:** `src/server/routers/__tests__/bookings.test.ts` (17), `reschedules.test.ts` (6),
`corporate-bookings.test.ts` (10, including one test — "does not count a personal (member)
booking toward corporate capacity for the same class" — added specifically to pin down this
finding going forward) — 33 new tests, all passing, plus the 4 from P0-1's `auth.test.ts` and 1
harness smoke test: 37 total. See `documents/testing-strategy.md` §0 for the full breakdown.

**Rollback:** N/A — test-only, no application code changed.

---

**Decision:** Scope the P1-1 domain extraction to genuinely identical, table-agnostic decision
logic only — not the full "credit-source adapter" abstraction originally sketched in
`refactoring-plan.md` P1-1.

**Context:** `refactoring-plan.md` P1-1 called for extracting shared booking-lifecycle logic
between `bookings.ts` (personal) and `corporate-bookings.ts` (corporate) into
`src/server/domain/`, explicitly warning: "Do not simply move code blindly... preserve deliberate
differences between personal and corporate booking flows."

**Options:**
1. Build a generic "credit source" adapter (`getBalance`/`debit`/`credit`) as originally sketched,
   parameterizing the entire `book`/`cancel` flow including waitlist-promotion credit adjustment.
2. Extract only the pieces verified to be byte-for-byte identical in *shape* today, and leave
   everything with a genuine semantic difference in each router, unabstracted.

**Chosen approach:** Option 2. Extracted to `src/server/domain/booking-lifecycle.ts`:
`hoursUntil` (previously duplicated in `bookings.ts`, `reschedules.ts`, `corporate-bookings.ts`),
`assertClassIsBookable` (cancelled/already-started checks — but only into `bookings.ts` and
`corporate-bookings.ts`; see the ordering note below for why `reschedules.ts` was excluded),
`resolveBookingOutcome` (the isFull → waitlisted/booked/creditsUsed decision), and
`isCancellationRefundable` (the refund-window check, parameterized by hours). Also extracted
`activeMembershipFor` (identical in `bookings.ts` and, it turns out, dead code in
`reschedules.ts` — see below) and moved the four scattered policy constants
(`UNLIMITED_CREDITS`, `FREE_CANCELLATION_HOURS`, `CORPORATE_FREE_CANCELLATION_HOURS`,
`FREE_RESCHEDULE_HOURS`) to `src/server/domain/policies.ts`, each router re-exporting its own
constant for backwards compatibility with any external importer.

**Explicitly NOT extracted, and why:**
- **Waitlist-promotion credit adjustment.** Reading both implementations side by side
  (`bookings.ts` cancel vs. `corporate-bookings.ts` cancel) surfaced a real semantic difference:
  personal promotion always deducts credits from the promoted member (clamped at zero via
  `Math.max(0, ...)`) unless their membership is unlimited; corporate promotion instead *skips
  the deduction entirely* if the company pool balance is insufficient
  (`company.creditPoolBalance >= row.cls.creditCost` guards the update). These are different
  degenerate-case behaviors — one always charges (possibly to zero), the other sometimes charges
  nothing at all. Forcing a shared parameterized function here risked silently picking one
  behavior for both flows. Left as two separate, still-duplicated-looking blocks, deliberately.
- **The class-bookability check ordering in `reschedules.ts`.** `bookings.ts`/
  `corporate-bookings.ts` check "is the class cancelled?" before "has it already started?".
  `reschedules.ts` checks the target class in the *opposite* order (started, then cancelled;
  verified by reading the file directly before assuming). A hypothetical class that is both
  cancelled and already started would therefore return a different error message depending on
  which router handled it — already true before this refactor, and preserved rather than
  silently unified by forcing `assertClassIsBookable` into `reschedules.ts`. `reschedules.ts`
  only picked up the shared `hoursUntil` and `FREE_RESCHEDULE_HOURS`, not the assertion function.
- **Capacity counting.** `bookings.book`/`corporateBookings.book` count against two entirely
  separate tables (`bookings` vs. `corporateBookings`) for the same class — the documented
  independent-capacity-pools finding from P0-3's characterization testing. `resolveBookingOutcome`
  takes the count as a plain number input; which table produces that count is untouched, so this
  divergence is fully preserved. See `refactoring-candidates.md` #7 and P1-4 (not yet
  implemented) for the separate question of whether to unify this.

**Reason:** The task's core mandate is behavior preservation. Where discovery's proposed design
(a generic adapter) turned out, on closer reading, to risk collapsing two different behaviors into
one, the more conservative extraction was chosen instead — real duplication removed, real
differences left alone and now more visible for it (each router's remaining logic is shorter,
making its still-present divergence easier to spot on a future read than when it was buried in a
much longer procedure body).

**Trade-offs:** Less aggressive deduplication than originally scoped — the promotion
credit-adjustment blocks remain duplicated in shape (though now shorter, since the surrounding
eligibility/outcome logic moved out). A future, explicitly product-approved decision to unify the
promotion edge-case behavior could revisit this with the domain module already in place to extend.

**Additional finding, incidental to this extraction:** `reschedules.ts`'s local
`activeMembershipFor` function was never actually called anywhere in that file (confirmed by
grepping for call sites before removing it) — it was dead code, not real duplication, despite
being byte-identical to `bookings.ts`'s version. It was deleted rather than migrated, since
nothing depends on it.

**Behavior impact:** None intended. Every error code, error message, status transition, and
credit calculation is byte-for-byte preserved — the extraction moves *how* each decision is
computed, not *what* it decides. `git diff` on each router shows only the specific lines that
changed shape (e.g. `if (cls.cancelled) {...} if (hoursUntil(...) <= 0) {...}` →
`assertClassIsBookable(cls)`), not any surrounding logic.

**Tests:** The full 37-test suite from P0-1/P0-3 (`auth.test.ts`, `bookings.test.ts`,
`reschedules.test.ts`, `corporate-bookings.test.ts`, `smoke.test.ts`) was run unchanged against
the refactored code — this is exactly the "characterize first, refactor second, re-run unchanged"
strategy `refactoring-plan.md` P1-1 called for. All 37 continued to pass with zero test-file
edits required, which is itself evidence the refactor didn't change observable behavior — had it,
the pre-existing assertions (exact credit amounts, exact statuses, exact error codes) would have
caught it. Also verified `tsc --noEmit` clean after each of the three router edits individually
(`bookings.ts`, `corporate-bookings.ts`, `reschedules.ts`), not just at the end, to localize any
type error immediately to the file that introduced it.

**Rollback:** Each router file (`bookings.ts`, `corporate-bookings.ts`, `reschedules.ts`) and the
two new domain files (`booking-lifecycle.ts`, `policies.ts`) can be reverted together as one unit;
the extraction was committed as a single logical change specifically so a revert doesn't leave the
routers half-migrated.

---

**Decision:** Wrap `bookings.book`, `bookings.cancel`, `corporateBookings.book`, and
`corporateBookings.cancel` in `ctx.db.transaction(async (tx) => {...})`.

**Context:** `database-notes.md` §8 and `refactoring-plan.md` P0-3 (renumbered P1-2 per the
implementation instructions) flagged that these four procedures each perform 2-4 sequential,
unwrapped read/write round-trips — a capacity check followed by an insert, or a cancellation
followed by a refund followed by a waitlist promotion — with no transaction boundary. Two
concurrent requests against the same class could both read "not full" before either writes,
producing a confirmed booking count above capacity; two concurrent cancellations could both read
the same oldest waitlisted booking and both attempt to promote it.

**Options:**
1. Leave as-is — the seed/demo traffic profile is low-concurrency, so the race is unlikely to
   surface in practice.
2. Wrap each procedure's full body in a single `db.transaction()`.

**Chosen approach:** Option 2.

**Reason:** This is a real correctness gap, not a hypothetical one, and SQLite's single-writer
locking model (the app's `journal_mode` is `delete`, not WAL) means wrapping in a transaction
gives genuine serialization for free — concurrent writer transactions queue rather than
interleave. The task's instructions explicitly called this out as a P1-2 item to address, "if the
existing database/library supports appropriate transactions" — `drizzle-orm/libsql`'s
`LibSQLDatabase.transaction(async (tx) => ...)` does, natively, no new dependency required.

**Implementation notes:** Every `ctx.db.*` call inside the wrapped procedure body was changed to
`tx.*` (the transaction handle), including calls that go through
`activeMembershipFor`/`getCompanyForMember` — both helpers' `db` parameter type was widened from
`typeof AppDb` to `typeof AppDb | Parameters<Parameters<typeof AppDb.transaction>[0]>[0]` so they
accept either the top-level handle or a transaction handle, since both expose the same
select/insert/update/delete query-building surface. A thrown `TRPCError` partway through a
transaction callback aborts and rolls back the transaction (Drizzle's documented behavior) before
the error propagates to the caller — this exactly matches the pre-existing behavior of "if a
validation check fails, nothing has been written yet," since in the original code every validation
check already ran before any write statement; the transaction boundary doesn't change *when*
writes happen relative to checks, only makes the writes atomic with each other.

**Trade-offs:** None observed. The transaction scope is the entire procedure body (reads and
writes together), which is broader than "wrap just the final writes" but is necessary — the
capacity count read must be inside the same transaction as the insert it gates, or the race isn't
actually closed.

**Behavior impact:** None intended for single-request behavior (every characterization test from
P0-3 passed unchanged). The intended, *new* effect is exclusively under concurrency: two
simultaneous requests against the same class now serialize instead of racing. This was not
independently verified with an actual concurrent-request test (see Tests below) — flagged as a
manual-verification gap, not asserted as proven.

**Tests:** All 37 characterization tests pass unchanged. A true concurrency test (firing two
`book` calls at literally the same class simultaneously and asserting only one confirms) was
judged out of scope for this pass — Vitest's default single-threaded test execution against a
single SQLite connection makes a meaningful concurrency test awkward to construct reliably without
more test-infrastructure investment than this item's risk level justified. Documented as an item
for `documents/testing-strategy.md` if this ever needs stronger proof.

**Rollback:** Revert `bookings.ts` and `corporate-bookings.ts`'s transaction wrapping independently
of `booking-lifecycle.ts`'s widened `Queryable` type (the type widening is backwards compatible on
its own and doesn't need to be reverted even if the transaction wrapping were).

---

**Decision:** Add `trainerProcedure` as trainer-only (excluding admin), and switch
`checkAvailability` to the existing `staffProcedure` rather than folding it into
`trainerProcedure` too.

**Context:** `refactoring-plan.md` P1-3 asked for a shared `trainerProcedure` to replace four
duplicated manual `if (ctx.user.role !== "trainer")` checks in `trainers.ts`. The implementation
instructions for this phase additionally described an expected hierarchy ending "...staff →
trainer/admin where appropriate → admin" and said "do not break admin access to trainer
functionality" — phrasing that could be read as asking for trainer-only procedures to admit
admins too.

**Problem:** Reading `trainers.ts` directly (not assuming the instruction's premise) showed that
today, exactly **one** of its five procedures — `checkAvailability` — already accepts both admin
and trainer (`if (ctx.user.role !== "trainer" && ctx.user.role !== "admin")`, message
`"Staff only."`, byte-identical to `staffProcedure`'s own check). The other four
(`upcomingClasses`, `availability`, `setAvailability`, `removeAvailability`) are strictly
trainer-only today — they operate implicitly on `ctx.user.id` with no target-trainer parameter, so
"admin access" was never present for them to begin with.

**Options:**
1. Make a single `trainerProcedure` that admits admin too (staff-equivalent), applied to all five
   procedures — satisfies the instruction's literal hierarchy phrasing, but **grants admins new
   access to four procedures they cannot call today**, a real authorization behavior change with
   no security-defect justification.
2. Add `trainerProcedure` as strictly trainer-only (matching current behavior exactly) for the
   four self-scoped procedures, and separately switch `checkAvailability` to the pre-existing
   `staffProcedure` (removing its now-redundant manual check) — preserves every procedure's
   current caller set exactly, while still fulfilling "do not break admin access to trainer
   functionality" for the one procedure that actually has any.

**Chosen approach:** Option 2.

**Reason:** The task's own non-negotiable rule — preserve existing behavior; only change
authorization "when explicitly fixing a documented security defect" — takes precedence over a
plausible-but-ambiguous phrase in the phase instructions. Nothing in discovery flagged the
four self-scoped procedures' trainer-only restriction as a defect; widening it would be an
unrequested product decision made unilaterally. The "do not break admin access" instruction is
fully satisfiable, and was satisfied, by ensuring `checkAvailability` — the one procedure that
already had staff-wide access — keeps it after the refactor.

**Trade-offs:** None — this is the interpretation that changes zero observable authorization
behavior anywhere in the app, which is the safest reading available given the ambiguity.

**Behavior impact:** None. Every procedure accepts exactly the same set of callers before and
after. Also removed now-unused `TRPCError`, `protectedProcedure`, and `users` imports from
`trainers.ts` (the last of these — `users` — was already unused before this change; a pre-existing
minor artifact, cleaned up incidentally while the import line was already being touched).

**Tests:** New `src/server/routers/__tests__/trainers.test.ts` (5 tests): trainer can call the
self-scoped procedures; member is rejected from all five; **admin is rejected from the four
self-scoped procedures** (the specific assertion that proves this refactor did not silently widen
access); both trainer and admin can call `checkAvailability`. All pass, alongside the full
42-test suite (37 prior + 5 new).

**Rollback:** Single-commit revert; no schema or data changes.

---

**Decision:** Extract only the post-query capacity arithmetic (`computeCapacityStatus`), leave the
personal/corporate capacity-pool divergence alone, and — on discovering `admin.classUtilisation`
is actually broken, not just "differently defined" — document rather than fix it.

**Context:** `refactoring-plan.md` P1-4 asked to "identify the legitimate business definition"
of class fullness and "centralize it only if the existing implementations are semantically
equivalent," having found four candidate definitions during discovery (`refactoring-candidates.md`
#7): `classes.list` (booked-only), `admin.classUtilisation` (booked+attended, "for reporting"),
`bookings.book` (booked-only, same table as `classes.list`), `corporateBookings.book` (booked-only,
separate table).

**Problem:** While writing a characterization test asserting `admin.classUtilisation` counts
`attended` bookings as "3" for a class with 1 booked + 2 attended, the test failed with an actual
value of "0" — not "a different but internally-consistent number," but unconditionally zero.
Direct SQL inspection (`.toSQL()`) proved this is a genuine bug: the subquery's `${classes.id}`
reference renders as an unqualified `"id"`, which SQL scoping resolves to the subquery's own
`bookings.id` column instead of the intended outer `classes.id`, because — unlike `classes.list`'s
otherwise-near-identical subquery, which joins `users` and therefore gets fully-qualified column
references from Drizzle — this query has no join.

**Options:**
1. Treat the discovery as within P1-4's scope (it's about "capacity counting," after all) and fix
   the subquery (e.g. add explicit table qualification, or a trivial join) as part of this pass.
2. Extract only the pieces that are genuinely safe to unify (the post-query `spotsLeft`/`full`
   arithmetic), leave the buggy query untouched, and document the bug thoroughly for a separate,
   explicitly-authorized fix.

**Chosen approach:** Option 2.

**Reason:** This is a correctness bug fix, not a refactor — it changes the actual output of
`/admin`'s utilisation panel from "always 0%" to "the real percentage," a visible product-behavior
change. The task's non-negotiable rule scopes authorized behavior changes to "explicitly fixing a
documented security defect"; this is a correctness defect, not a security one, and P1-4's own
instructions say "if there are intentional differences, preserve them" — the appropriately
cautious reading, given genuine uncertainty about whether 0%-always was ever intentional (it
plainly wasn't, but the *product* implication of suddenly showing real numbers, e.g. to whoever
already built expectations around a permanently-empty utilisation panel, is not this pass's call
to make unilaterally). Matches the same reasoning already applied to the personal/corporate
capacity-pool divergence and the kiosk-eligibility finding: document real, surprising findings;
don't silently fix them into this refactor's diff.

**Trade-offs:** The bug remains live in the app after this pass. `/admin`'s utilisation panel
continues to show 0% for every class until someone explicitly authorizes and implements the fix
(likely a one-line change: qualify the column, e.g. `sql\`... where ${bookings.classId} =
${sql.raw('"classes"."id"')} ...\`` or simpler, add a join).

**Behavior impact:** None from this decision itself — the bug's behavior (always 0) is unchanged,
now merely documented and pinned down by a test instead of silently present.

**Tests:** `src/server/routers/__tests__/classes.test.ts` — 4 tests: `classes.list` correctly
reports `spotsLeft`/`full` for partial, full, and mixed-status (waitlisted/cancelled/attended
excluded) scenarios via the new shared `computeCapacityStatus`; and one test explicitly asserting
`admin.classUtilisation`'s actual current (buggy) output, with a full inline comment explaining
the root cause, cross-checked against `classes.list`'s correct output for the same underlying
data in the same test. All 46 tests (42 prior + 4 new) pass.

**Rollback:** `computeCapacityStatus`'s extraction and wiring into `classes.ts` can be reverted
independently of the `classUtilisation` finding, which involves no code change to revert.

---

**Decision:** Split `admin.ts` by frontend-page grouping (dashboard/attendance/reports), not by
the abstract category names (stats/revenue/attendance) originally sketched in
`refactoring-candidates.md` #8, and merge the split routers back into one flat `admin` namespace
via tRPC's `mergeRouters`.

**Context:** `refactoring-plan.md` P1-5 called for splitting the 269-line, 9-procedure `admin.ts`
"God router" into focused files, preserving every `trpc.admin.*` call path so no frontend code
needs to change.

**Options:**
1. Split by the category names discovery originally proposed (`admin-stats.ts`,
   `admin-revenue.ts`, `admin-attendance.ts`), grouping `expiringMemberships` under "attendance."
2. Split by which frontend page actually consumes each procedure (`documents/frontend-map.md`
   already recorded this exactly): `AdminPage` → `stats`, `classUtilisation`;
   `AdminAttendancePage` → `checkinsPerDay`, `topTrainers`, `noShowList`; `AdminReportsPage` →
   `revenueByMonth`, `revenueByMethod`, `expiringMemberships`, `refundCount`.

**Chosen approach:** Option 2 — `admin-dashboard.ts`, `admin-attendance.ts`, `admin-reports.ts`.

**Reason:** `expiringMemberships` is membership data, not attendance data — grouping it under
"attendance" (option 1) would have been an arbitrary category invented during discovery before
the frontend consumers were cross-referenced. The frontend-map.md grouping is not arbitrary: it's
literally which page breaks if that file has a bug, which is the more useful organizing principle
for "where do I look when `/admin/reports` is wrong."

**Implementation:** Added `mergeRouters = t.mergeRouters` to `src/server/trpc.ts` (alongside the
existing `router`/procedure exports) rather than importing `mergeRouters` from `@trpc/server`
directly in `_app.ts` — keeps the one file that already centralizes every tRPC primitive doing so
consistently. `_app.ts`'s `admin:` entry became
`mergeRouters(adminDashboardRouter, adminAttendanceRouter, adminReportsRouter)`; a plain object
spread (`{...routerA, ...routerB}`) was deliberately avoided, since each built router object
carries its own `_def` as an own property, and spreading would let the last one clobber the
others' internal procedure records — `mergeRouters` combines them correctly.

**Trade-offs:** None identified — purely a file-organization change.

**Behavior impact:** None. Every `trpc.admin.*` call path is unchanged; verified by
`tsc --noEmit` (would fail immediately on any renamed/missing procedure) and by directly
HTTP-probing all nine `admin.*` procedures against the running dev server as `admin@flexfit.test`,
all returning `200` with plausible data (including live confirmation of the `classUtilisation`
bug from the P1-4 finding, now visible on real seeded data: class 97 "HIIT Circuit" reports
`booked: 0` despite having real bookings).

**Tests:** No new tests needed — this is a pure structural move with no new logic branches;
existing 46-test suite passing (unchanged) plus the live HTTP probe above is the appropriate
verification level for a file-reorganization change.

**Rollback:** `git revert` the single commit; restores `admin.ts` and the direct import in
`_app.ts`. No schema or data changes.

---

**Decision:** Extract `RequireRole` as a presentational-only component (takes `user` as a prop,
does not query `auth.me` itself), applied only to the three pages that already had duplicated
inline role-gate logic — not retrofitted onto the five admin pages that never had a client-side
gate.

**Context:** `refactoring-plan.md` P1-6 / `frontend-map.md`'s "Repeated role-gate pattern" finding:
`kiosk/page.tsx`, `admin/attendance/page.tsx`, and `trainer/schedule/page.tsx` each duplicated an
`if (user?.role !== "X") return <p>Access denied...</p>;` block with slightly different wording;
five other admin pages (`reports`, `companies`, `companies/[id]`, `announcements`, and the main
`/admin` dashboard) have no equivalent client-side check at all, relying entirely on the server
procedure tier to reject unauthorized queries.

**Options:**
1. Have `RequireRole` do its own `trpc.auth.me.useQuery()` internally, so pages can drop their own
   call to it.
2. Have `RequireRole` take the already-fetched `user` as a prop, adding no data-fetching of its
   own.
3. Apply the extracted component only to the 3 pages with pre-existing duplicated logic.
4. Also add `RequireRole` to the 5 pages that currently have no client-side gate, for consistency.

**Chosen approach:** Option 2 (prop-based, no internal query) + Option 3 (scope limited to the 3
pages with genuine duplication).

**Reason:** Option 1 would add a second `auth.me` call site's worth of *conceptual* data-fetching
responsibility to a component whose job is presentation, and — while React Query would likely
dedupe it against each page's own existing call in practice — Option 2 has zero chance of any
duplicate-request behavior change, which is the safer choice for a change with no correctness
upside either way. On scope: Option 4 would change what unauthorized visitors currently see on 5
pages that have never shown a friendly "Access denied" message (they show a loading state that
resolves to nothing, or a raw `error.message`) — that is a new client-side behavior, not a
deduplication of existing behavior, and the task's instructions for this exact item said "Do not
move authorization responsibility to the client" and (elsewhere) to preserve existing behavior
unless explicitly authorized. Extracting the shared component for genuinely duplicated logic
(Option 3) satisfies P1-6's stated goal without that scope creep.

**Trade-offs:** The inconsistency `frontend-map.md` originally flagged (some admin pages show a
friendly denial message, others don't) still exists after this change — only *reduced* from "3
independently-worded duplicates + 5 pages with nothing" to "1 shared component used by 3 pages +
5 pages with nothing." Closing that fully is a legitimate follow-up but requires a product decision
about what the other 5 pages should show, which is out of scope here.

**Behavior impact:** None for the 3 updated pages — same role check, same conditions, same
messages (preserved verbatim as the `message` prop), just centralized. Verified the check
*ordering* was preserved exactly where a second early-return existed alongside the role gate: in
the original `admin/attendance/page.tsx` and `trainer/schedule/page.tsx`, the role check ran
strictly before the loading check; the refactored version nests the loading check inside
`RequireRole`'s children so it's still only evaluated after the role check passes, matching the
original sequence precisely (confirmed by re-reading both files side by side before and after).

**Operational note:** while live-verifying these pages against the running dev server, the server
(already running for ~1.5 hours across this whole session, PID had drifted from 17664 to 7164 at
some point without my initiating it) was found serving 404s for routes unrelated to this change
(`/schedule`, unedited since P0-2). This pointed to dev-server/webpack HMR staleness, not a code
defect — confirmed by `tsc --noEmit` passing clean and `/` still resolving normally. Restarted the
dev server (`taskkill` the stale process, cleared `.next`, fresh `pnpm dev`) rather than debug a
transient tooling state; this is exactly the kind of dev-server restart the task's Final
Verification instructions anticipate ("restart dev server if needed"), done here slightly ahead of
the final pass because it was blocking this step's live verification. Not run concurrently with
any build. All routes resolved correctly (200, no error overlay) after the restart.

**Tests:** No new automated tests (frontend-only, no test infrastructure for component rendering
in this project — see `documents/testing-strategy.md` §6 for why that's out of scope). Verified
via `tsc --noEmit`, the full 46-test suite (unaffected, confirms no accidental logic coupling),
and live HTTP checks of all 3 pages across unauthenticated/admin/trainer sessions post-restart —
every response was `200` with no error overlay in the server-rendered HTML.

**Rollback:** `git revert` the single commit; purely client-side, no API or data contract change.

---

**Decision:** Deduplicate `reschedules.reschedule`/`validateReschedule` via one shared
`validateRescheduleRequest` function that returns a discriminated result (`{valid:true, ...data}`
or `{valid:false, code, reason}`), rather than deleting the unused `validateReschedule` query or
leaving the ~90%-duplicated logic in place; also wrapped `reschedule`'s writes in a transaction
while restructuring it.

**Context:** `refactoring-plan.md` P1-7, following on from the discovery-phase finding
(`refactoring-candidates.md`, reschedules.ts entry) that `reschedule` (mutation) and
`validateReschedule` (query) independently re-implement the same 10-step validation sequence —
one throwing `TRPCError`s, the other returning `{valid, reason}`. A grep confirmed
`validateReschedule` has **zero** frontend call sites (only its own definition matches
`grep -r validateReschedule src`) — the same "possibly dead code" flag discovery left
unconfirmed.

**Options:**
1. Delete `validateReschedule` outright, since nothing in this codebase's frontend calls it —
   this would eliminate the duplication entirely (one implementation, not two).
2. Extract the shared validation into one function both procedures call, keeping both public API
   surfaces.

**Chosen approach:** Option 2.

**Reason:** `validateReschedule` being unused by the *current frontend* is not the same as it
being safe to delete — it's still a live, callable, exported procedure in the API contract (as
this whole implementation session has repeatedly relied on calling arbitrary procedures directly
via HTTP for verification, so "unused by the bundled frontend" plainly doesn't mean
"unreachable"). Removing a procedure is exactly the kind of "deliberately alter an existing API
contract" action the task's instructions require stopping to confirm before doing — so it was not
done unilaterally. Deduplicating without removing anything satisfies P1-7 fully without touching
that boundary.

**Implementation:** `src/server/domain/reschedule-validation.ts` exports
`validateRescheduleRequest(db, userId, fromBookingId, toClassId)`, replicating all 10 checks in
their original order with their original messages verbatim, returning either a
`RescheduleValidationSuccess` (carrying the already-fetched `originalBooking`, `originalClass`,
`targetClass`, `targetIsFull` — needed by the mutation to actually perform the reschedule) or a
`RescheduleValidationFailure` (`code` + `reason`). `reschedule` throws
`new TRPCError({ code: result.code, message: result.reason })` on failure — reproducing the exact
original error codes (`NOT_FOUND`/`FORBIDDEN`/`BAD_REQUEST`/`CONFLICT`) per check.
`validateReschedule` returns `{ valid: false, reason: result.reason }` or
`{ valid: true, targetIsFull: result.targetIsFull }`, matching its original response shape
exactly (callers of this query never saw a `code` field, so it's correctly omitted from its
output). Also wrapped `reschedule`'s post-validation writes in `ctx.db.transaction(...)`, using
the same reasoning already documented for P1-2 (`bookings.book`/`cancel`,
`corporateBookings.book`/`cancel`) — `reschedule` has the identical capacity-check-then-insert
race shape and was already being restructured in this change, making it low-incremental-cost to
close the same gap here rather than leave it as a known-but-unaddressed loose end.

**Trade-offs:** None identified for the deduplication itself. The incidental transaction wrap
carries the same (already-accepted) trade-off as P1-2: no true concurrent-request test exists to
empirically prove the race is closed, relying instead on SQLite's writer-serialization guarantee.

**Behavior impact:** None. Every check, order, message, and error code is preserved exactly —
verified by running the full pre-existing 46-test suite unchanged against the refactored code
(all pass) before adding any new tests.

**Tests:** Added 3 new tests directly exercising `validateReschedule` (previously only
`reschedule`, the mutation, had direct coverage): valid-request shape, a rejection reason that's
cross-checked against the mutation's rejection for the *same* inputs (proving the shared function
truly is shared, not two functions that happen to agree today), and a not-found case proving the
query never throws (returns `{valid:false}` instead, exactly as before). 49 tests total (46 prior
+ 3 new), all passing.

**Rollback:** `git revert` the single commit; reverts `reschedules.ts` and removes the new domain
file together. No schema or data changes.

---

**Decision:** Extract `ClassCard` verbatim to its own file; decompose the 255-line company detail
page into four small, individually-typed components (`TopUpForm`, `AddMemberForm`,
`LinkedMembersList`, `RecentBookingsList`) rather than the three larger "panels" originally
sketched, and derive their prop types via `inferRouterOutputs<AppRouter>` rather than
`ReturnType<typeof trpc....useQuery>`.

**Context:** `refactoring-plan.md` P1-8 (frontend-map.md's "components doing too much" finding):
`trainer/schedule/page.tsx` defined `ClassCard` inline; `admin/companies/[id]/page.tsx` mixed four
mutations, four toggle states, three UI regions, and `any`-typed row callbacks in one 255-line
file.

**Options for the company detail page split:**
1. Three panels (`CreditPoolPanel`, `LinkedMembersPanel`, `RecentBookingsPanel`), each owning both
   its stat tile and its conditional form/list together, as originally sketched in
   `refactoring-candidates.md` #9.
2. Extract each existing JSX block (top-up form, add-member form, linked-members list,
   recent-bookings list) verbatim into its own component, leaving the two-tile stat row and page
   shell in the parent exactly as they were.

**Chosen approach:** Option 2.

**Reason:** The original page renders its two stat tiles side-by-side in one grid row, with the
forms appearing full-width *below* both tiles — not grouped per-tile. Option 1 would require each
panel to own both its tile and its form together, which either breaks the tile row's grid layout
or requires an awkward two-part render per panel (tile in one place, form rendered elsewhere via
the same component) — either risks a visible layout change, which the task's instructions
explicitly warn against ("do not change visual design unnecessarily"). Option 2 moves the exact
same JSX subtrees into their own files with zero DOM restructuring, verified by keeping the page's
render order and conditionals identical to before.

**Type derivation:** The first attempt used `NonNullable<ReturnType<typeof trpc.foo.useQuery>["data"]>`
to derive prop types from the already-typed parent query, avoiding an extra import — this failed
to typecheck (`ReturnType` on an overloaded/generic hook without invoking it resolved to `{}`).
Switched to the standard tRPC pattern, `inferRouterOutputs<AppRouter>["router"]["procedure"]`,
which resolved correctly on the first retry.

**Callback precision:** The original top-up form's Cancel button closed the form without
refetching, while a successful top-up closed the form *and* refetched. `TopUpForm` was given two
separate callback props (`onSuccess`, `onCancel`) rather than one combined `onDone`, specifically
to preserve this distinction — an earlier draft with a single callback would have triggered an
unnecessary (harmless, but not identical) refetch on cancel.

**Trade-offs:** None identified. `ClassCard`'s known N+1-shaped per-row query fan-out
(`documents/frontend-map.md`) was left exactly as-is — folding those two queries into
`trainers.upcomingClasses`'s own response is a separate, larger server-response-shape change, not
attempted here.

**Behavior impact:** None. Verified via `tsc --noEmit`, the full 49-test suite (server-side,
unaffected by this frontend-only change), and live HTTP checks of `/trainer/schedule` (as both an
authorized trainer and a denied admin, exercising `ClassCard`) and `/admin/companies/[id]` (for a
real seeded company, exercising all four extracted components) — all returned `200` with no error
overlay.

**Tests:** No new automated tests (no component-rendering infrastructure in this project, per
`documents/testing-strategy.md` §6, same reasoning as P1-6). Verified via typecheck + full
existing suite + live route checks as above.

**Rollback:** `git revert` the single commit; purely client-side, no API or data contract change.

---

**Decision:** Diagnose the Schedule page defect via direct HTTP probing of the running dev server,
not by adding temporary logging/instrumentation to the source.

**Context:** The task requires establishing the root cause of "stuck on Loading schedule..."
without modifying application source files during discovery.

**Problem:** The obvious way to debug a suspected client-side React Query issue is to add
`console.log`s inside the component or the query function. That would violate the "no source
modification during discovery" constraint.

**Options considered:**
1. Add temporary logging to `schedule/page.tsx`, revert afterward.
2. Install a browser automation tool (Playwright) to capture real Network-tab traffic.
3. Probe the already-running dev server's tRPC HTTP endpoint directly, replicating the exact
   request shape the browser sends, using only `fetch()` from a throwaway Node script (no repo
   files touched).

**Chosen approach:** Option 3.

**Reason:** It requires zero source changes and zero new dependencies, it directly tests the
hypothesis (does the *backend* behave correctly for this exact query shape?), and — combined with
static source inspection of the two call sites using the unstable `new Date().toISOString()`
pattern and cross-referencing every other `useQuery` call site in the app — it was sufficient to
reach a high-confidence, evidenced conclusion without options 1 or 2.

**Trade-offs:** Does not produce an actual browser DevTools Network-tab capture, which would be
the single most visually convincing piece of evidence. This gap is explicitly documented as an
"item requiring manual verification" in `baseline.md` §10 rather than glossed over.

**Behavior impact:** None — no code was changed.

**Verification:** The direct probes (single-call and full batched-call replication, both
unauthenticated and as `rahul.k@example.com`) are documented with full request/response detail in
`baseline.md` §7-8.

---

**Decision:** Do not run `pnpm build`.

**Context:** Phase 13 (testing audit) asks whether the production build succeeds.

**Problem:** A `next dev` process was found already running on port 3000 (PID 17664). The
project's own README explicitly states that running `pnpm build` while `pnpm dev` is active
corrupts the shared `.next` directory and causes the dev server to start throwing
`MODULE_NOT_FOUND`.

**Options considered:**
1. Stop the running dev server, run the build, restart the dev server.
2. Run the build anyway and accept the risk.
3. Skip the build check, document it as unverified, and let a human run it separately (e.g. in a
   second checkout, or after intentionally stopping the dev server themselves).

**Chosen approach:** Option 3.

**Reason:** Stopping a process this session did not start, on the user's own machine, without
being asked to, is exactly the kind of action the task's safety guidance asks to avoid taking
unilaterally — it's reversible in principle, but doing it silently to satisfy a documentation
checklist item is not proportionate. The README's own warning made option 2 an easy reject.

**Trade-offs:** The production-build status is genuinely unverified in this discovery pass — noted
explicitly as an "item requiring manual verification," not silently assumed to pass.

**Behavior impact:** None.

**Verification:** N/A — deferred to a human running `pnpm build` in a separate checkout or after
stopping their own dev server.

---

**Decision:** Do not run `pnpm lint` / `next lint`.

**Context:** Phase 13 also asks whether linting exists and passes.

**Problem:** No ESLint config file exists anywhere in the repo, and `eslint` is not a declared
dependency. `next lint`'s documented first-run behavior, when no config is present, is to
interactively offer to install and scaffold ESLint — which would both install a new dependency
and modify `package.json`, both explicitly out of scope for a read-only discovery phase.

**Options considered:**
1. Run `next lint` and see what happens (risk: it might actually attempt the install/scaffold
   non-interactively in this environment, or hang waiting for a prompt that will never come since
   stdin is not interactive here).
2. Skip it, document the absence of ESLint as a finding, defer the decision of "should ESLint be
   added" to a separate, explicitly-scoped decision.

**Chosen approach:** Option 2.

**Reason:** The dependency policy for this task requires justifying any new dependency before
installing it; auto-triggering an interactive scaffolding flow by running a script is the same
as installing a dependency without that justification step, just via an indirect path.

**Trade-offs:** No lint signal at all is available yet for this codebase.

**Behavior impact:** None.

**Verification:** N/A — deferred; if ESLint is wanted, it should be a deliberate, separately
justified addition (see `testing-strategy.md` §1, `refactoring-plan.md` "Explicitly deferred").

---

**Decision:** Classify the `auth.me` `passwordHash` exposure as a documented finding, not an
immediate fix.

**Context:** Phase 12 (security audit) explicitly instructs: "Do not silently change security
behavior during discovery... If something is clearly a serious security flaw, flag it as HIGH
PRIORITY / SECURITY FINDING."

**Problem:** This is an unambiguous, currently-live, easily-fixed issue. The temptation is to "just
fix the one-liner" since the risk of the fix itself is low.

**Options considered:**
1. Fix it immediately during discovery, since the fix is small and low-risk.
2. Document it thoroughly (root cause, evidence, proposed fix, risk assessment) and leave the
   actual change for the explicitly-scoped implementation phase.

**Chosen approach:** Option 2.

**Reason:** The task's stop condition is explicit and unconditional: "Do NOT modify existing
application source files... After completing discovery, STOP." There is no carve-out for
"unless it's an easy, obviously-good fix." Treating this one issue as an exception would
undermine the entire premise of a discovery phase with a hard boundary — the value of that
boundary is that everything downstream (the user, or a reviewer) can trust that *nothing* changed
without a separate, explicit go-ahead, without having to audit for exceptions.

**Trade-offs:** The vulnerability remains live in the codebase for one more review cycle than
strictly necessary.

**Behavior impact:** None (yet) — this decision is to defer, not to change anything.

**Verification:** Documented in full in `refactoring-candidates.md` #2 and `refactoring-plan.md`
P0-1, ready to implement on the next explicit instruction.

---

**Decision:** Treat "business rules enforced only in the UI" findings (kiosk eligibility checks,
`bookings.markAttended`) as candidates requiring a product decision, not a straightforward bug fix.

**Context:** Phase 12 asks to identify "business rules enforced only in UI" as a security/
robustness finding.

**Problem:** Unlike the `passwordHash` leak (unambiguously a defect with no legitimate reason to
keep it), it's not certain whether the current kiosk behavior (UI-only enforcement) is an oversight
or an intentional "staff can override with judgment" design — front-desk software often
deliberately lets a human override a soft warning.

**Options considered:**
1. Assume it's a bug and plan to add server-side enforcement.
2. Document it as an open question requiring product input, and explicitly flag that "fixing" it
   would be a genuine behavior change (an action currently possible would become blocked).

**Chosen approach:** Option 2.

**Reason:** The task's core mandate — preserve existing behavior, improve internal structure —
means a change that newly *rejects* an action the current system allows is a product change, not
a refactor, regardless of how it's motivated. Making that call unilaterally would violate "we are
not changing business requirements."

**Trade-offs:** The gap remains open and undecided; it's possible this is genuinely fine as-is.

**Behavior impact:** None — documented only, in `refactoring-candidates.md` #6 and flagged as
"explicitly deferred" in `refactoring-plan.md`.

**Verification:** N/A until a product decision is made.

---

**Decision:** Use `NODE_PATH` + a scratchpad-directory script to query `flexfit.db` directly,
rather than writing a diagnostic script into the repository.

**Context:** Needed to verify seed row counts, indexes, foreign keys, and pragmas independently of
trusting the task's stated baseline numbers.

**Problem:** The natural way to run a quick Node script against `@libsql/client` is to place it in
the project directory so `require()` resolves `node_modules` normally — but that would create an
untracked file inside the repository being audited, which is exactly the kind of incidental
footprint a read-only discovery phase should avoid leaving behind.

**Options considered:**
1. Write the script into the repo, delete it afterward.
2. Write the script to the session's scratchpad directory and set `NODE_PATH` to the repo's
   `node_modules` when invoking it, so no repo file is ever created.

**Chosen approach:** Option 2.

**Reason:** Leaves `git status` inside `flexfit-studio` unaffected at every point during
discovery — verifiable at any time, not just at the end after remembering to clean up.

**Trade-offs:** Slightly more awkward invocation (`NODE_PATH=... node /abs/path/to/script.js`).

**Behavior impact:** None — read-only `SELECT`/`PRAGMA` statements only, confirmed no `INSERT`/
`UPDATE`/`DELETE` in the script.

**Verification:** `git status` inside `flexfit-studio` confirmed clean immediately before and
after every diagnostic command run in this session (also reflected in `baseline.md` §1).
