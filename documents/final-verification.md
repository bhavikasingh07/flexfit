# Final Verification — FlexFit Studio Refactor

This is the closing report for the implementation phase (P0/P1/P2 of
`documents/refactoring-plan.md`), following the discovery phase documented in the rest of
`documents/`. It records what changed, what was verified, what was deliberately deferred, and
what still needs a human's eyes.

## 1. Implementation summary

All 3 P0 items, all 8 P1 items, and a review of the P2 backlog were completed. Every item shipped
as its own commit with a corresponding decision record in `documents/refactoring-decisions.md`.
Two genuine, previously-undocumented defects were discovered and documented (not silently fixed)
along the way — see §11.

| Item | Status |
|---|---|
| P0-1: `auth.me` passwordHash leak | Fixed |
| P0-2: Schedule/RescheduleModal unstable query key | Fixed |
| P0-3: Characterization tests (booking/cancellation/waitlist/reschedule) | 33 tests added |
| P1-1: Extract shared booking domain logic | Done, scope narrowed (see decisions log) |
| P1-2: Transaction safety | 4 core procedures wrapped; 2 lower-risk ones noted, not wrapped |
| P1-3: `trainerProcedure` middleware | Done, kept trainer-only (did not widen to admin) |
| P1-4: Unify capacity counting | Done, plus found a live `admin.classUtilisation` bug |
| P1-5: Split `admin.ts` God router | Done |
| P1-6: Shared `RequireRole` component | Done, scoped to the 3 pages with real duplication |
| P1-7: Deduplicate reschedule validation | Done |
| P1-8: Frontend component extraction | Done (`ClassCard`, 4 company-detail components) |
| P2 | Reviewed — all 3 original items already covered by P1-6/7/8 |

## 2. Architecture — before and after

**Before:** 12 routers, all business logic and Drizzle queries inline in procedure bodies, no
domain layer, no repository layer, duplicated helpers (`hoursUntil` ×3, `activeMembershipFor` ×2,
reschedule validation ×2), a 269-line `admin.ts` mixing 9 unrelated reporting queries, three
duplicated `if (ctx.user.role !== "trainer")` checks, an inline `passwordHash` leak, an unstable
query-key bug on the public schedule page, no transaction boundaries anywhere, zero tests.

**After:** `src/server/domain/` holds the genuinely-shared, table-agnostic decision logic
(`booking-lifecycle.ts`, `reschedule-validation.ts`, `policies.ts`, `users.ts`); routers are
thinner and call into it; `admin.ts` is split into three page-aligned files merged back into one
flat namespace; `trpc.ts` has a `trainerProcedure` tier alongside `staffProcedure`/`adminProcedure`;
the four highest-risk write procedures (`bookings.book`/`cancel`, `corporateBookings.book`/`cancel`,
`reschedules.reschedule`) run inside `db.transaction(...)`; the frontend has a shared
`RequireRole` component and 5 new focused components (`ClassCard` + 4 company-detail pieces); 49
router-level tests exist, all passing, covering every P0-priority business rule from
`documents/testing-strategy.md`.

**What did not change:** database schema (`src/db/schema.ts` untouched, confirmed by `git diff`),
seed behavior, every business rule's actual numbers (12h/24h/4h/999 constants unchanged), every
tRPC procedure's name/input/output contract except `auth.me`'s output (documented, intentional),
no new dependencies (confirmed: `package.json`/`pnpm-lock.yaml` diff is empty).

## 3. Files added

**Domain layer:** `src/server/domain/{policies,booking-lifecycle,reschedule-validation,users}.ts`

**Split admin routers:** `src/server/routers/{admin-dashboard,admin-attendance,admin-reports}.ts`
(replacing `admin.ts`, removed)

**Frontend components:** `src/components/RequireRole.tsx`, `src/components/ClassCard.tsx`,
`src/components/companies/{TopUpForm,AddMemberForm,LinkedMembersList,RecentBookingsList}.tsx`

**Test infrastructure:** `vitest.config.ts` (repo root),
`src/server/routers/__tests__/{test-db,test-caller,fixtures,smoke}.ts` plus five test suites:
`{auth,bookings,corporate-bookings,reschedules,trainers,classes}.test.ts`

## 4. Files changed (behavior-relevant)

`src/server/trpc.ts` (added `trainerProcedure`, `mergeRouters`), `src/server/routers/auth.ts`
(sanitized `me`), `src/server/routers/members.ts` (reuses shared sanitizer),
`src/server/routers/{bookings,corporate-bookings,reschedules,classes,trainers}.ts` (domain
extraction, transactions), `src/server/routers/_app.ts` (admin router merge),
`src/app/schedule/page.tsx`, `src/components/reschedule-modal.tsx` (stable query keys),
`src/app/kiosk/page.tsx`, `src/app/admin/attendance/page.tsx`, `src/app/trainer/schedule/page.tsx`
(RequireRole), `src/app/admin/companies/[id]/page.tsx` (component extraction).

**39 files changed, 2886 insertions, 1219 deletions** (`git diff c33f54c..HEAD --stat -- src/`).

## 5. Tests added

49 tests across 7 files, all passing (`npx vitest run`):

| File | Count | Covers |
|---|---|---|
| `smoke.test.ts` | 1 | Vitest `@` alias resolution (harness regression guard) |
| `auth.test.ts` | 3 | `auth.me` sanitization (P0-1) |
| `bookings.test.ts` | 17 | Booking, cancellation, waitlist promotion, ownership/staff auth |
| `reschedules.test.ts` | 9 | Reschedule mutation + `validateReschedule` query parity |
| `corporate-bookings.test.ts` | 10 | Corporate booking/cancellation, pool debits, independent capacity |
| `trainers.test.ts` | 5 | `trainerProcedure` vs `staffProcedure` boundaries |
| `classes.test.ts` | 4 | Capacity arithmetic + the `classUtilisation` bug characterization |

## 6. Checks performed (this session, final pass)

| Check | Command | Result |
|---|---|---|
| Git safety | `git status`, `git branch -a`, `git log` | Clean tree, `backup-original` unchanged at `c33f54c`, 14 commits ahead of `origin/main` on `main`, nothing pushed |
| Typecheck | `npx tsc --noEmit` | Clean, 0 errors |
| Unit/integration tests | `npx vitest run` | 49/49 passing |
| Production build | `pnpm build` (dev server stopped first, `.next` cleared) | **Succeeded** — 17 routes compiled (including the 3 split admin routers under one merged namespace), no type/lint errors reported by the build |
| Dev server restart | manual, after build | Verified `Ready` and serving before live checks |
| Live end-to-end | 30 scripted checks against the running app | **30/30 passed** — see §7 |
| Dependency diff | `git diff -- package.json pnpm-lock.yaml` | Empty — no new dependencies |
| Debug cruft scan | grep for `console.log`/`TODO`/`FIXME`/`debugger` in `src/` | Only pre-existing, untouched `src/db/seed.ts` progress logging |
| Tracked-artifact scan | `git ls-files` vs `.gitignore` patterns | No `flexfit.db`/`node_modules`/`.next`/`tsconfig.tsbuildinfo` accidentally tracked |
| Schema diff | `git diff -- src/db/schema.ts` | Empty — schema untouched throughout |

## 7. Live end-to-end verification (against the real running app)

All 30 checks passed. Full flow, in order: member/trainer/admin login, wrong-password rejection,
`auth.me` response confirmed free of `passwordHash`, public schedule listing, member dashboard
(profile + membership), booking a real class (credits deducted correctly), duplicate-booking
rejection, rescheduling that booking to another instance of the same class (original booking
flips to `cancelled`), cancelling the resulting booking well outside the free-cancellation window
(credits fully restored — net-zero effect on the account), the waitlist endpoint, trainer
`upcomingClasses`/`availability` (and a member correctly rejected from the same), and all nine
merged `admin.*` procedures plus `adminCompanies.list` (and a member correctly rejected from
`admin.stats`).

**Database impact of this verification:** net-zero on credits (started and ended at 11 for the
test member); `bookings`/`reschedules` tables gained legitimate audit rows from real booking/
reschedule/cancel operations (this is expected — cancelling a booking never deletes its row, by
design, matching documented behavior). No data was corrupted or hand-edited; every mutation went
through the real API.

## 8. Schedule issue resolution

**Root cause (established during discovery, `documents/baseline.md` §8):** `new Date().toISOString()`
computed inline as a `useQuery` input on every render produced an unstable TanStack Query cache
key, causing a self-sustaining refetch loop that never let the page settle out of its loading
state.

**Fix (P0-2):** the timestamp is now captured once per page mount (`schedule/page.tsx`) or once
per modal-open (`reschedule-modal.tsx`), keeping the query input's *value* — not just its object
reference — stable across re-renders. No API contract, filtering, or ordering change.

**Verification:** `tsc --noEmit` clean; the page's server-rendered HTML confirmed non-crashing
before and after; live HTTP checks confirmed `classes.list` returns correct, stable data (55
upcoming classes at time of this check). **A live browser DevTools Network-tab capture showing
request volume stabilize was not performed in this environment** (no browser automation tool
available without adding a dependency) — this remains the one recommended manual confirmation
step, unchanged from what was already flagged during discovery.

## 9. Security — fixed vs. deferred

**Fixed:**
- `auth.me` no longer returns `passwordHash` (P0-1). Verified by regression test and live probe.

**Explicitly deferred (documented, not fixed — each requires a product/security decision this
implementation phase was not authorized to make unilaterally):**
- `classes.byId` is `publicProcedure` and returns full member rosters (name + email) to
  unauthenticated callers. Not currently reachable from any frontend page, but callable directly.
- `trainers.checkAvailability` (via `staffProcedure`) lets a trainer query *any* trainer's
  availability, not just their own — no ownership restriction on the `trainerId` input.
- `bookings.markAttended`/`corporateBookings.markAttended` perform no server-side re-check of
  membership expiry or remaining credits at check-in time; the kiosk UI enforces this
  client-side only.

These three are unchanged from discovery — re-confirmed present in the current code, not
newly introduced or newly fixed.

## 10. Known limitations (unchanged from discovery, still true)

No ESLint configuration, no CI pipeline, no `.env.example`. `pnpm test` on a totally clean
checkout still requires `pnpm db:push && pnpm db:seed` first (test harness copies the real,
migrated `flexfit.db`).

## 11. Pre-existing issues found during implementation (new since discovery)

1. **`admin.classUtilisation`'s `booked`/`utilisation` fields are always `0`, for every class** —
   a genuine SQL correlated-subquery column-qualification bug (an unqualified `"id"` inside the
   subquery resolves to the subquery's own `bookings.id` instead of the intended `classes.id`,
   because that query — unlike `classes.list`'s near-identical one — has no join to force Drizzle
   to fully-qualify column references). Confirmed live on real seeded data during P1-5's
   verification (class 97 "HIIT Circuit" reports `booked: 0` despite having real bookings). The
   "Class utilisation" panel on `/admin` has always shown 0% for every class. **Not fixed** — a
   correctness bug fix, not a refactor, changing visible admin-dashboard output. Full mechanism in
   `documents/behavior-inventory.md` (admin router entry) and
   `documents/refactoring-candidates.md` #7.
2. **Personal and corporate bookings do not share one capacity pool for the same class** —
   `corporateBookings.book`'s fullness check counts only `corporateBookings` rows, never `bookings`
   rows. A `capacity = 1` class can end up with one confirmed personal booking *and* one confirmed
   corporate booking simultaneously. Discovered while writing P0-3's characterization tests;
   preserved as-is (not fixed) since it may be intentional (separate corporate allocation) — a
   product decision, not a refactor decision.
3. **`reschedules.ts`'s `activeMembershipFor` helper was dead code** — byte-identical to
   `bookings.ts`'s version but never called anywhere in that file (confirmed by grep before
   removing it during P1-1).

None of these were introduced by this refactor — all three are pre-existing behaviors of the
original codebase, surfaced by writing tests and reading code more closely than the discovery
pass required.

## 12. Items requiring manual verification

1. Browser DevTools confirmation that `/schedule` no longer issues a runaway stream of requests
   (§8) — the fix is verified correct by source reasoning and live data checks, but not by an
   actual captured Network tab.
2. Visual/UX review of the three pages touched by `RequireRole` (§P1-6) and the four company-detail
   components (§P1-8) in a real browser — confirmed non-crashing and correctly authorized/denied
   via HTTP, not visually inspected.
3. A true concurrent-request test proving the P1-2/P1-7 transaction wrapping actually closes the
   capacity-check race under real concurrency (relies on SQLite's writer-serialization guarantee,
   not empirically load-tested).
4. Whether `admin.classUtilisation`'s bug (§11.1) and the personal/corporate capacity divergence
   (§11.2) should be fixed — both require a product decision, not a technical one.
5. `next lint` / ESLint were not run or added (discovery-phase decision, still applies — would
   require installing a new dependency).

## 13. Important architectural decisions (see `documents/refactoring-decisions.md` for full detail)

- Domain extraction (P1-1) was deliberately scoped narrower than originally sketched: the
  waitlist-promotion credit-adjustment step and `reschedules.ts`'s class-bookability check order
  were left unshared because reading both implementations side by side revealed real, not
  cosmetic, differences between the personal and corporate flows.
- `trainerProcedure` was kept trainer-only (excluding admin) despite the implementation
  instructions' phrasing suggesting a wider hierarchy — verified from source that admin never had
  access to the four self-scoped trainer procedures, and widening it would have been an
  unauthorized authorization change.
- `RequireRole` and the company-detail component split were both scoped to avoid any visual
  layout change, even where a more "complete" refactor was sketched during discovery.
- `validateReschedule`, confirmed to have zero frontend callers, was deduplicated rather than
  deleted — removing a live, callable procedure is an API-contract change requiring explicit
  confirmation this phase did not have.

## 14. Bottom line

The application's behavior is unchanged except for the two P0 fixes (both explicitly authorized:
one security, one confirmed defect) and the `mergeRouters`-based admin router split (verified
contract-identical). TypeScript compiles clean, 49 tests pass, the production build succeeds, and
a live 30-point end-to-end pass against the real running application — spanning authentication,
scheduling, booking, rescheduling, cancellation, credits, waitlisting, trainer functions, and
every admin reporting endpoint — passed without a single failure. Two genuine pre-existing defects
were found and documented, not silently patched. `backup-original` remains untouched at the
original commit for comparison or rollback at any time.
