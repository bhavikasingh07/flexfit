# Refactoring Candidates — FlexFit Studio

Concrete, evidenced problems only — no stylistic preferences. Each candidate follows the required
structure: current location, current responsibility, problem, why it matters, proposed
improvement, risk, expected benefit, verification strategy. Ordered roughly by importance, not by
file location.

---

## #1 — Duplicated booking/cancellation/waitlist domain logic (personal vs. corporate)

- **Current location:** `src/server/routers/bookings.ts` and
  `src/server/routers/corporate-bookings.ts`
- **Current responsibility:** each router independently implements the full booking lifecycle —
  eligibility checks, capacity/waitlist logic, refund-window math, waitlist promotion — against
  its own credit source (personal membership vs. company pool)
- **Problem:** `book`, `cancel`, and `markAttended` are ~70% line-for-line structurally identical
  between the two files. The `hoursUntil()` helper is copy-pasted verbatim in three files
  (`bookings.ts:16`, `reschedules.ts:18`, `corporate-bookings.ts:20`); `activeMembershipFor()` is
  copy-pasted verbatim in two (`bookings.ts:20`, `reschedules.ts:22`).
- **Why it matters:** any future change to the booking/waitlist/cancellation rules (e.g. "also
  notify the promoted member," "change the FIFO tie-break rule") must be applied correctly in
  two-to-three places by hand. This is exactly how the two free-cancellation-window constants
  (12h personal vs. 24h corporate) currently manage to stay correct only by luck of not yet
  needing a shared change — the first time someone updates one and forgets the other, the two
  systems silently diverge in a way no test would catch (there are no tests).
- **Proposed improvement:** extract a parameterized domain module (e.g.
  `src/server/domain/booking-lifecycle.ts`) that takes a small "credit source" adapter (get
  balance, debit, credit) and the applicable free-cancellation-hours constant, and implements
  `bookAgainstCapacity`, `cancelWithRefundAndPromotion`, `hoursUntil` once. Both routers become
  thin callers supplying their table-specific adapter.
- **Risk:** medium — this is the highest-value but also highest-touch extraction; the two flows
  are *almost* but not *exactly* identical (e.g. corporate `markAttended` inserts
  `checkins.bookingId: null`, member `markAttended` inserts the real ID), so the extraction must
  preserve those specific divergences deliberately, not accidentally unify them.
- **Expected benefit:** single source of truth for the booking/waitlist algorithm; the constant
  divergence (12h vs 24h) becomes an explicit, visible parameter instead of an implicit fact you
  have to know to preserve.
- **Verification strategy:** before touching either router, write behavior tests against the
  *current* code covering: successful book, book-when-full (waitlist), duplicate-booking
  conflict, cancel-with-refund (boundary at exactly 12h/24h), cancel-without-refund (just under
  the boundary), cancel-triggers-promotion (FIFO order), for both personal and corporate flows.
  Only refactor once these pass against the original code, then confirm they still pass unchanged
  against the extracted version.

**Status: IMPLEMENTED (P1-1), scope narrowed from the original proposal.** `hoursUntil`,
`assertClassIsBookable` (cancelled/started checks), `resolveBookingOutcome` (waitlist-vs-booked +
credit-charge decision), `isCancellationRefundable`, and `activeMembershipFor` were extracted to
`src/server/domain/booking-lifecycle.ts`; the four policy constants moved to
`src/server/domain/policies.ts`. The originally-proposed generic "credit source" adapter around
`bookAgainstCapacity`/`cancelWithRefundAndPromotion` was **not** built — reading both
implementations side by side during implementation surfaced a genuine semantic difference in the
waitlist-promotion credit-adjustment step (personal always deducts, clamped at zero; corporate
skips the deduction entirely if the pool balance is insufficient) that a shared function risked
silently unifying. That piece remains deliberately duplicated in each router. Full reasoning in
`documents/refactoring-decisions.md`. All 37 characterization tests (written before this change)
pass unchanged against the refactored routers.

---

## #2 — `auth.me` leaks `passwordHash` to the client — HIGH PRIORITY / SECURITY FINDING

- **Current location:** `src/server/routers/auth.ts:18`
- **Current responsibility:** return the current session's user info to the frontend (consumed by
  `NavBar` on every page, plus every page that itself calls `trpc.auth.me.useQuery()`)
- **Problem:** `me: publicProcedure.query(({ ctx }) => ctx.user)` returns the entire `users` row
  object, including `passwordHash` (the scrypt salt+digest), verbatim in the JSON response.
  Confirmed live during this discovery: a batched request as `rahul.k@example.com` returned
  `"passwordHash":"2554a3a0894bcc3fc5ba5e1066e7fba6:c776..."` in the response body.
- **Why it matters:** this ships a cryptographic secret to every authenticated client on every
  page load, needlessly increasing the attack surface (browser extensions, any future XSS,
  anyone glancing at DevTools Network tab, anything that logs response bodies). It is also
  internally inconsistent: `src/server/routers/members.ts:108` explicitly destructures out
  `passwordHash` before returning a user row (`const { passwordHash: _omit, ...safe } = user;`),
  proving the team was aware this needs to happen — it was simply missed in `auth.ts`.
- **Proposed improvement:** introduce one shared `sanitizeUser(user: User)` helper (e.g. in
  `src/server/domain/users.ts` or similar) that strips `passwordHash`, and use it in both
  `auth.me` and `members.byId` (replacing that file's local inline destructure) so there is one
  place this guarantee is made, not two independent implementations of "remember to omit the
  hash."
- **Risk:** low — this is a pure response-shape narrowing; no consumer of `auth.me` anywhere in
  the frontend reads `passwordHash` (grepped — none do), so removing it changes nothing
  observable in the UI.
- **Expected benefit:** closes a real, currently-live information-disclosure gap with a
  one-function change and no behavior risk to any existing feature.
- **Verification strategy:** grep all frontend usages of `trpc.auth.me` to confirm none destructure
  or forward `passwordHash` (already done in this discovery — none do); after the change, repeat
  the same direct-HTTP probe used in this discovery session and confirm `passwordHash` no longer
  appears in the response body for the same login.

---

## #3 — Business logic embedded directly inside tRPC procedure bodies (systemic, not one-off)

- **Current location:** all 12 files in `src/server/routers/`, most visibly `bookings.ts`,
  `corporate-bookings.ts`, `reschedules.ts`, `classes.ts`, `plans.ts`
- **Current responsibility:** each `.mutation()`/`.query()` callback simultaneously validates
  input shape (via the `.input()` Zod schema), enforces business rules, and executes the Drizzle
  queries that implement them, all in one function body — some over 100 lines (`bookings.book` is
  ~90 lines, `bookings.cancel` ~100 lines).
- **Problem:** there is no boundary between "what should happen" (domain rules: eligibility,
  capacity, refund windows, waitlist ordering) and "how it's persisted" (Drizzle calls). This
  makes the rules hard to unit-test in isolation (you can't test "is this cancellation refundable"
  without spinning up a tRPC context and a real/mocked database), and hard to read at a glance —
  a reviewer must parse SQL-shaped code to find the three or four actual business decisions buried
  inside it.
- **Why it matters:** this is precisely why the current codebase has zero tests despite `vitest`
  being configured — there is no pure, dependency-free function to test the rules against; every
  test would have to be a full integration test through a real database.
- **Proposed improvement:** for the highest-value routers (`bookings`, `corporate-bookings`,
  `reschedules`, `plans`), extract pure decision functions (e.g. `isRefundEligible(startsAt, now,
  freeCancellationHours)`, `resolveBookingOutcome(capacity, currentBookedCount)`) that take plain
  data in and return plain data out, with the router procedure left responsible only for
  fetching the data, calling the pure function, and persisting the result.
- **Risk:** medium — requires careful line-by-line extraction to avoid subtly changing evaluation
  order (e.g. some checks currently short-circuit in a specific sequence that produces a specific
  error message; the order must be preserved exactly, see `behavior-inventory.md` for the
  documented sequence in each procedure).
- **Expected benefit:** makes `documents/testing-strategy.md`'s proposed behavior-focused unit
  tests actually cheap to write (pure functions, no DB needed for the rule tests themselves).
- **Verification strategy:** same as #1 — snapshot current behavior with tests first, refactor,
  confirm tests still pass unchanged.

---

## #4 — Repeated manual trainer-role checks instead of a `trainerProcedure` middleware

- **Current location:** `src/server/routers/trainers.ts` — `upcomingClasses` (line 9),
  `availability` (line 39), `setAvailability` (line 64), `removeAvailability` (line 109), each
  with an identical `if (ctx.user.role !== "trainer") throw new TRPCError({ code: "FORBIDDEN", ...
  })` block
- **Current responsibility:** restrict four procedures to trainer-role callers only
- **Problem:** `src/server/trpc.ts` already establishes the pattern for exactly this
  (`staffProcedure`, `adminProcedure` as composed middleware), but no `trainerProcedure` was ever
  added, so the check was hand-duplicated four times instead.
- **Why it matters:** if a fifth trainer-only procedure is ever added and the author forgets the
  check (easy, since it's not enforced by the type system the way a procedure tier is), it
  silently becomes accessible to any authenticated user. This is a maintenance/safety risk, not a
  currently-exploited bug — today all four existing call sites do have the check.
- **Proposed improvement:** add `export const trainerProcedure = protectedProcedure.use(({ ctx,
  next }) => { if (ctx.user.role !== "trainer") throw ...; return next({ ctx }); });` to
  `src/server/trpc.ts` alongside the existing tiers, and switch the four procedures in
  `trainers.ts` to use it.
- **Risk:** very low — mechanical, the resulting authorization behavior is identical to today's,
  just expressed once instead of four times.
- **Expected benefit:** removes duplication, and makes "this procedure is trainer-only" visible at
  a glance from the procedure builder used, consistent with every other tier in the codebase.
- **Verification strategy:** confirm each of the four procedures still rejects a non-trainer
  caller with the same `FORBIDDEN` code (the error message text may need to stay identical if
  anything depends on it — grepped, nothing in the frontend inspects the message text for these
  four, only renders `error.message` generically).

**Status: IMPLEMENTED (P1-3).** `trainerProcedure` added to `src/server/trpc.ts`, trainer-only
(admin excluded, matching current behavior exactly — see `documents/refactoring-decisions.md` for
why this was deliberately not widened despite ambiguous phrasing in the implementation
instructions). `checkAvailability` (the one procedure that already admitted both admin and
trainer) was switched to the pre-existing `staffProcedure` instead, preserving its wider access.
5 new authorization tests in `trainers.test.ts` confirm both the trainer-only and staff-wide
boundaries hold.

---

## #5 — Unstable query-key pattern causes the Schedule infinite-loading defect

- **Current location:** `src/app/schedule/page.tsx:9-11`,
  `src/components/reschedule-modal.tsx:30-37`
- **Current responsibility:** fetch the list of classes starting from "now"
- **Problem:** `new Date().toISOString()` is computed inline as part of the `useQuery` input on
  every render, producing a different TanStack Query cache key every render — see
  `baseline.md` §8 for the full mechanism and evidence. This is the confirmed root cause of the
  reported "stuck on Loading schedule..." symptom.
- **Why it matters:** it is a live, user-visible defect on one of the app's most important public
  pages, and it silently spends real database/network resources in an unbounded loop while it's
  happening.
- **Proposed improvement:** compute the `from` timestamp **once** per mount (e.g.
  `useState(() => new Date().toISOString())` or `useMemo(() => new Date().toISOString(), [])`),
  so the query input's value is stable across re-renders. This preserves the intended behavior
  exactly ("show classes from roughly now onward") while fixing the cache-key instability.
- **Risk:** very low — this is a one-line-per-call-site change with no business-rule implications;
  the "from now" semantics are unchanged, only *when* "now" is captured changes (once per mount
  instead of every render, which is what the UI text and page purpose already imply was intended).
- **Expected benefit:** the Schedule page (and the reschedule modal) will load and stay loaded
  correctly, and will stop issuing an unbounded stream of redundant requests.
- **Verification strategy:** repeat this session's direct HTTP probing after the fix and confirm a
  stable request count; ideally also confirm via browser DevTools Network tab that opening
  `/schedule` results in one request, not a continuous stream (see `baseline.md` §10, item 2 —
  this is the recommended manual confirmation step either way).

---

## #6 — Booking eligibility enforced only in the kiosk UI, not server-side

- **Current location:** `src/app/kiosk/page.tsx:50-54,168` (client-side `isMembershipExpired` /
  `hasNoCredits` computation disabling the check-in button) vs.
  `src/server/routers/bookings.ts:257-293` (`markAttended`, no equivalent server-side check)
- **Current responsibility:** prevent staff from checking in a member whose membership has
  expired or who has no credits left
- **Problem:** the actual enforcement exists only as a disabled HTML button; the tRPC procedure
  that performs the check-in does not re-verify membership status at all — it only checks that
  the booking's status is `"booked"`.
- **Why it matters:** this is "business rules enforced only in UI," exactly the anti-pattern
  called out for this audit — any direct API call (or a future non-kiosk client) bypasses the
  check entirely. That said: credits were already deducted at booking time, so this isn't a
  credit-theft vector, but it does mean an expired membership can still receive a valid check-in
  record, which is a real (if lower-severity) business-rule gap.
- **Proposed improvement:** move the expired-membership/no-credits check into
  `bookings.markAttended` itself (as a warning-level response or a hard block — this is a product
  decision, not something to decide unilaterally during a refactor; document the decision in
  `refactoring-decisions.md` once made) so the rule holds regardless of which client calls it.
- **Risk:** medium — this is a genuine **behavior change** (the current app allows the check-in;
  a server-side block would newly reject it), so it must not be made silently. Flagged here for
  awareness; any actual change requires explicit product sign-off per the task's "preserve
  existing behavior" mandate.
- **Expected benefit:** consistent enforcement regardless of client.
- **Verification strategy:** requires a product decision first (see Risk); once decided, add a
  test asserting the chosen behavior explicitly so it can't silently regress either direction
  again.

---

## #7 — Four inconsistent definitions of "how full is a class"

- **Current location:** `src/server/routers/classes.ts:36-40` (`booked` subquery,
  `status = 'booked'`), `src/server/routers/admin.ts:72-76` (`classUtilisation`'s `booked`
  subquery, `status in ('booked','attended')`), `src/server/routers/bookings.ts:127-132`
  (`book`'s own capacity count, `status = 'booked'` against the `bookings` table),
  `src/server/routers/corporate-bookings.ts:131-141` (`book`'s own capacity count,
  `status = 'booked'` against the **separate** `corporateBookings` table)
- **Current responsibility:** determine class capacity/fullness for four different purposes
  (public listing, admin utilisation reporting, personal booking-time enforcement, corporate
  booking-time enforcement)
- **Problem:** these are four independently-written implementations of what is conceptually one
  question. Two disagreements exist: (a) `admin.classUtilisation` counts `attended` bookings
  toward fullness, the others don't; (b) **personal and corporate bookings are counted against
  two entirely separate tables and never combined** — confirmed by a characterization test added
  during implementation (`src/server/routers/__tests__/corporate-bookings.test.ts`, "does not
  count a personal (member) booking toward corporate capacity for the same class"): a
  `capacity = 1` class can end up with one confirmed personal booking **and** one confirmed
  corporate booking simultaneously. See `documents/behavior-inventory.md` ("CORPORATE") for the
  full writeup of this specific finding.
- **Why it matters:** the utilisation-reporting divergence (a) isn't necessarily a bug —
  utilisation reporting *arguably should* count attended sessions differently from live-capacity
  enforcement. The personal/corporate divergence (b) is more consequential: it means the studio's
  *actual* physical capacity for a class can be exceeded by design of the current code, which is
  either a deliberate "corporate seats are a separate allocation" policy or an oversight — the
  code gives no signal either way.
- **Proposed improvement:** name the concepts explicitly (e.g. `liveCapacityCount` — booked only,
  used for enforcement/listing — vs. `historicalUtilisationCount` — booked+attended, used for
  reporting) as distinct, shared query helpers, so divergence (a) becomes a documented,
  intentional design decision. For divergence (b), **do not merge the two counts** without an
  explicit product decision — this was evaluated during the P1-4 implementation step and
  deliberately deferred; see `documents/refactoring-decisions.md` for the specific decision
  record once P1-4 is implemented.
- **Risk:** low for (a) — a naming/extraction change, not a behavior change, as long as each call
  site is mapped to the helper that reproduces its *current* filter exactly. Any change to (b)
  would be a genuine, product-visible capacity-semantics change, explicitly out of scope for a
  behavior-preserving refactor per the task's non-negotiable rule.
- **Expected benefit:** removes ambiguity for future maintainers; makes the next person who
  touches capacity logic aware there are (at least) two legitimate "fullness" concepts and one
  cross-system gap that needs a product owner's call, not a developer's guess.
- **Verification strategy:** for each of the four call sites, confirm any extracted helper
  produces byte-identical output to the current inline query, backed by the characterization
  tests in `src/server/routers/__tests__/bookings.test.ts` and `corporate-bookings.test.ts`.

**Status: PARTIALLY IMPLEMENTED (P1-4), plus one new HIGH-PRIORITY correctness finding.**

The safely-unifiable piece was extracted: `computeCapacityStatus(capacity, bookedCount)`
(`src/server/domain/booking-lifecycle.ts`) now provides the shared `spotsLeft`/`full` arithmetic
used by both `classes.list`'s row-mapping and `resolveBookingOutcome` (already used by
`bookings.book`/`corporateBookings.book` since P1-1) — this only unifies *post-query* arithmetic
on numbers already fetched, so it carries no risk to any query's SQL shape. Divergence (b)
(personal vs. corporate capacity pools) was left alone, as planned, pending a product decision.

**While writing a characterization test for divergence (a), a genuine, pre-existing bug was
found: `admin.classUtilisation`'s `booked` count is always 0, for every class, unconditionally.**
This is not the "intentional divergence" originally assumed in this candidate's write-up — it's a
SQL correlated-subquery column-qualification bug (`${classes.id}` renders as an unqualified
`"id"` that gets shadowed by the subquery's own `bookings.id` column, because this query — unlike
`classes.list`'s — has no join to force Drizzle to fully-qualify column references). Full
mechanism, confirmed via `.toSQL()` inspection, in `documents/behavior-inventory.md`'s `admin`
router entry. **This means the "Class utilisation" section of `/admin` has always shown 0% for
every class** — a real, currently-live correctness bug in production behavior, not a refactoring
concern. A dedicated test (`classes.test.ts`, "characterizes the current (buggy) behavior") now
pins this down explicitly so it can't regress further or get silently "fixed" without deliberate
review. **Not fixed in this pass** — flagged as HIGH PRIORITY / CORRECTNESS FINDING, deferred the
same way the P0-1 security finding was deferred during discovery, pending explicit authorization
to change visible admin-dashboard output.

---

## #8 — `admin.ts` is a 269-line "God router" mixing nine unrelated reporting queries

- **Current location:** `src/server/routers/admin.ts`
- **Current responsibility:** stats tiles, class utilisation, revenue by month, revenue by
  method, expiring memberships, refund count, check-ins per day, top trainers, no-show list — all
  independent, read-only, admin-only aggregate queries
- **Problem:** none of these nine procedures depend on each other or share any code, yet they all
  live in one file. This is a discoverability/navigation cost, not a correctness problem — but it
  is the single largest procedure count in any router (9, versus the next-largest at 8 for
  `corporateBookings`/`bookings`, though those at least share real logic).
- **Why it matters:** as the reporting surface grows (and admin dashboards tend to grow), this
  file will keep accumulating unrelated queries with no forcing function to split it, making it
  progressively harder to find "the noShowList query" among growing unrelated neighbors.
- **Proposed improvement:** split by report category — e.g. `admin-stats.ts` (`stats`,
  `classUtilisation`), `admin-revenue.ts` (`revenueByMonth`, `revenueByMethod`, `refundCount`),
  `admin-attendance.ts` (`checkinsPerDay`, `topTrainers`, `noShowList`,
  `expiringMemberships`) — each still registered under the same `admin` namespace in
  `_app.ts` via tRPC's router-merging (`router({ ...adminStatsRouter, ...adminRevenueRouter })`
  or nested sub-routers), so **no frontend call site changes** (`trpc.admin.stats`,
  `trpc.admin.noShowList`, etc. keep working identically).
- **Risk:** very low — purely a file-organization change with tRPC's merge semantics preserving
  every existing call path.
- **Expected benefit:** easier navigation as the reporting surface grows; no behavior change at
  all.
- **Verification strategy:** confirm every existing `trpc.admin.*` call site
  (`AdminPage`, `AdminAttendancePage`, `AdminReportsPage`) resolves identically after the split
  (this is mechanically checkable via TypeScript — if a call site breaks, `tsc --noEmit` catches
  it immediately).

**Status: IMPLEMENTED (P1-5), grouping revised from the original proposal.** Split into
`admin-dashboard.ts` (`stats`, `classUtilisation`), `admin-attendance.ts` (`checkinsPerDay`,
`topTrainers`, `noShowList`), `admin-reports.ts` (`revenueByMonth`, `revenueByMethod`,
`expiringMemberships`, `refundCount`) — grouped by which frontend page actually consumes each
procedure (per `frontend-map.md`) rather than the abstract category names originally sketched
here, since that turned out to be the more useful organizing principle (`expiringMemberships` is
membership data consumed by the reports page, not attendance data as originally guessed). Merged
back into one flat `admin` namespace in `_app.ts` via a new `mergeRouters` export added to
`trpc.ts`. All 9 `trpc.admin.*` call paths verified unchanged via `tsc --noEmit` and a live HTTP
probe of every procedure against the running dev server.

---

## #9 — Weakly-typed, multi-concern admin company detail page

- **Current location:** `src/app/admin/companies/[id]/page.tsx` (255 lines, the largest page in
  the app)
- **Current responsibility:** credit pool top-up, linked-member search/link/unlink, recent
  corporate booking history — three distinct UI regions, four mutations, four pieces of toggle
  state, all in one file, with `user: any`, `member: any`, `booking: any` used in three `.map()`
  callbacks instead of the tRPC-inferred types (`adminCompanies.getById`'s return type is fully
  known — the `any`s are unnecessary given the query is already typed).
- **Problem:** the file mixes three independent user flows with no sub-component boundaries,
  making it hard to reason about any one flow (e.g. the top-up form) without scrolling past the
  other two, and the `any` typing means TypeScript can no longer catch a typo like
  `member.mail` instead of `member.email` in this file.
- **Why it matters:** this is the page most likely to need a new feature next (e.g. "remove a
  top-up," "filter booking history by date"), and it's currently the hardest page in the app to
  safely extend.
- **Proposed improvement:** extract `CreditPoolPanel`, `LinkedMembersPanel`, and
  `RecentBookingsPanel` as sibling components under `src/components/companies/`, each receiving
  typed props derived from `adminCompanies.getById`'s inferred return type (via
  `inferRouterOutputs<AppRouter>` or similar, already available given `@trpc/react-query` is in
  use) instead of `any`.
- **Risk:** low — pure presentational extraction, no query/mutation logic changes; risk is
  limited to prop-passing mistakes, which TypeScript will catch once `any` is removed.
- **Expected benefit:** each panel becomes independently readable and testable; removes three
  avoidable type-safety gaps.
- **Verification strategy:** visual/manual comparison of the page before and after (same DOM
  structure, same behavior), plus `tsc --noEmit` passing with the `any`s removed.

**Status: IMPLEMENTED (P1-8), grouping revised from the original proposal.** Split into
`TopUpForm`, `AddMemberForm`, `LinkedMembersList`, `RecentBookingsList` (`src/components/companies/`)
— four smaller components mapping 1:1 to the page's existing JSX blocks, rather than the three
larger tile+content "panels" originally proposed, to avoid any risk of changing the stat-tile grid
layout (see `documents/refactoring-decisions.md` for the full reasoning). All `any` usages
removed, typed via `inferRouterOutputs<AppRouter>`. Page reduced from 255 to ~95 lines.

---

## #10 — Scattered free-window/credit constants with no single discoverable home

- **Current location:** `FREE_CANCELLATION_HOURS = 12` (`bookings.ts:11`), `UNLIMITED_CREDITS =
  999` (`bookings.ts:14`), `FREE_RESCHEDULE_HOURS = 4` (`reschedules.ts:16`),
  `CORPORATE_FREE_CANCELLATION_HOURS = 24` (`corporate-bookings.ts:18`)
- **Current responsibility:** encode the four business-policy numbers that govern refund/
  reschedule/unlimited-plan behavior
- **Problem:** each constant is defined and exported from the router file that happens to use it
  first, with no single place a new engineer can look to see "what are all the studio's timing
  policies at a glance." They are individually well-named and commented, which is good — this is
  a discoverability issue, not a naming or documentation quality issue.
- **Why it matters:** low severity on its own, but it compounds with #1 (duplicated logic) — if
  the booking/cancellation logic is ever extracted into a shared domain module (per #1), these
  four constants naturally want to move with it, becoming named parameters to that module rather
  than router-local exports.
- **Proposed improvement:** if and when #1 is implemented, move these four constants alongside
  the extracted domain module (e.g. `src/server/domain/policies.ts`, constants only, no logic) so
  they're colocated with the code that interprets them. **Do not** create this file in isolation
  before #1 — a constants-only file with no logic attached is exactly the kind of "dumping ground
  utils module" the task brief warns against creating.
- **Risk:** very low, contingent entirely on #1's risk profile since it's the same change.
- **Expected benefit:** one glance answers "what are this studio's timing policies," once #1 is
  done.
- **Verification strategy:** same as #1 (this candidate has no independent verification path — it
  is not a standalone change).

**Status: IMPLEMENTED (as part of P1-1).** All four constants now live in
`src/server/domain/policies.ts` with their values unchanged; each router re-exports its own
constant for backwards compatibility with anything importing it from the router module directly.
