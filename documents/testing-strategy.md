# Testing Strategy — FlexFit Studio

## 0. Implementation-phase update: tests actually added

This section reflects what was actually built during implementation; §1-7 below are the original
discovery-phase analysis and are left intact as a record of the starting state.

**Harness** (`src/server/routers/__tests__/`):
- `vitest.config.ts` (repo root) — declares the `@` → `./src` alias Vitest needs (it does not
  read `tsconfig.json`'s `paths` on its own; discovered as a blocker on the first test run).
- `test-db.ts` — copies the real, already-migrated `flexfit.db` to a throwaway temp file per test
  (so schema always matches `src/db/schema.ts` exactly, no hand-written DDL to drift), then wipes
  all seeded rows so each test brings deterministic fixtures instead of depending on `seed.ts`'s
  layout. Cleanup is best-effort (Windows can briefly hold the native libsql file handle after
  `close()`; a failed temp-file delete no longer fails an otherwise-passing test).
- `test-caller.ts` — builds `appRouter.createCaller({ db, user, token })` directly, bypassing
  `createContext()`'s cookie-reading (which needs a real Next.js request). This works for every
  router except `auth.login`/`auth.logout`, which call `next/headers`'s `cookies()` directly and
  are untestable through this harness without mocking `next/headers` (not currently mocked — a
  known, documented gap, not a silent omission).
- `fixtures.ts` — minimal builders (`makeUser`, `makePlan`, `makeMembership`, `makeClass`,
  `makeBooking`, `makeCompany`, `linkCompanyMember`) plus `isoDaysFromNow`/`isoHoursFromNow`
  helpers for precise boundary-condition test data.

**Test files and counts (all passing as of this update):**

| File | Tests | Covers |
|---|---|---|
| `smoke.test.ts` | 1 | `@` alias resolves under Vitest (regression guard for the harness itself) |
| `auth.test.ts` | 3 | P0-1: `auth.me` sanitization (no `passwordHash`, all legitimate fields present, `null` when signed out) |
| `bookings.test.ts` | 17 | Successful booking + credit deduction, insufficient credits, no/expired membership, duplicate booking, full-class waitlisting without charge, unlimited-membership non-deduction, cancelled/started-class rejection, refund at/inside the 12h window, waitlist never refunded, FIFO waitlist promotion, no promotion on waitlisted-cancel, ownership/staff authorization, double-cancel rejection |
| `reschedules.test.ts` | 6 | Same-class-name move with credit carryover, 4h cutoff rejection, cross-class-name rejection, cancelled-destination rejection, waitlist-on-full-destination, ownership rejection |
| `corporate-bookings.test.ts` | 10 | Pool debit on booking, unlinked/inactive-company rejection, insufficient-pool rejection, full-class waitlisting, 24h window refund/no-refund (including the 12-24h band that differs from the personal 12h rule), FIFO promotion against the pool, ownership rejection, **and the newly-discovered personal/corporate independent-capacity finding** (see below) |

**Total: 37 tests, all passing**, run via `pnpm exec vitest run` (or the whole suite via
`npx vitest run`).

**Finding surfaced while writing these tests (not assumed, not from discovery — found by writing
a test and watching it fail against real code):** `corporateBookings.book`'s fullness check counts
only `corporateBookings` rows, never `bookings` rows, for the same class — the two systems do not
share one capacity pool. First attempt at a "class is full" fixture (a personal booking) didn't
make the corporate booking waitlist, which is what led to discovering this. Documented in
`documents/behavior-inventory.md` ("CORPORATE") and `documents/refactoring-candidates.md` #7, and
preserved as-is (not "fixed") per the task's behavior-preservation mandate — closing it would be a
product-visible capacity-semantics change, not a refactor.

## 1. Current state (verified this session)

| Check | Result |
|---|---|
| Test runner configured | Yes — `vitest ^2.1.8` in `devDependencies`, `"test": "vitest run"` script |
| Vitest config file | None (`vitest.config.*` not found) — runs on Vitest's defaults |
| Test files | **Zero** — `npx vitest run` → `No test files found, exiting with code 1` |
| ESLint | Not configured — no config file, `eslint` not a dependency; `next lint` not run this session (would prompt to install/scaffold, out of scope for read-only discovery) |
| TypeScript strict typecheck | **Passes clean** — `npx tsc --noEmit` produced no output, exit 0 |
| Production build | Not attempted — dev server is currently running and the README explicitly warns against running `pnpm build` concurrently with `pnpm dev` (would corrupt the shared `.next` directory) |
| CI configuration | None found — no `.github/workflows` directory |

**Bottom line:** the project currently has type-safety as its only automated correctness signal.
There is no behavioral test coverage of any kind, so nothing today would catch a regression in
booking, cancellation, credit, or authorization logic.

## 2. Why this matters for the refactor specifically

The task's central constraint is **preserve existing behavior while improving structure**. Without
tests, "preserving behavior" during a refactor can only be verified by manual re-reading and
manual click-through — both of which are error-prone for logic as branch-heavy as
`bookings.cancel` (refund window + waitlist promotion + credit math, ~100 lines, many
interdependent conditions). Writing tests **against the current, unmodified code first** is the
single most effective thing that can be done before any refactoring begins, because:

1. A passing test suite against the *original* implementation is a literal, executable
   specification of current behavior — exactly what `documents/behavior-inventory.md` describes
   in prose.
2. The same suite, run unchanged against the *refactored* implementation, is the actual proof of
   behavior preservation the task demands — better than "I read the diff carefully."

This is why `refactoring-plan.md` sequences "write characterization tests" as a prerequisite step
before each P0/P1 change, not as cleanup afterward.

## 3. Recommended approach: test through the router layer, not through HTTP or the UI

Because tRPC procedures are just plain async functions once you have a context, the fastest,
most direct way to test business logic is to call router procedures directly (e.g.
`appRouter.createCaller(testContext)`) against a real (temporary, file-based or `:memory:`)
SQLite database seeded with known fixture data — not by spinning up the Next.js dev server and
issuing HTTP requests (slow, flaky, requires a running process), and not by testing through React
components (tests implementation details of rendering, not the business rules themselves).

This also means **no new dependency is required** — `@trpc/server`'s `createCaller` is already
part of `@trpc/server`, already a direct dependency. `better-sqlite3`/`@libsql/client` (already a
dependency) can point at a throwaway temp file per test run, mirroring exactly how `src/db/index.ts`
already connects, just with a different `DB_FILE`.

Per the task's dependency policy (prefer the existing stack, avoid installing anything not
strictly necessary), this approach requires **zero new packages** — only test fixtures and
`vitest` test files.

## 4. Priority order for business-critical test coverage

Ordered by risk × likelihood of a refactor accidentally changing behavior, drawing directly on
`behavior-inventory.md`'s documented rules:

### P0 — must have before touching the relevant router in a refactor

1. **Booking (`bookings.book`)**
   - Books successfully when an active membership with sufficient credits exists
   - Rejects when no active membership exists (`FORBIDDEN`)
   - Rejects when credits are insufficient, except when membership is unlimited (`>= 999`)
   - Waitlists instead of booking when the class is at capacity, with `creditsUsed: 0`
   - Rejects a duplicate booking for the same class+user (`CONFLICT`)
   - Rejects booking a cancelled class or a class that already started
2. **Cancellation (`bookings.cancel`)**
   - Refunds credits exactly at and above the 12-hour boundary; does not refund just under it
   - Refunds nothing for a waitlisted booking (`creditsUsed: 0` by construction)
   - Promotes the single oldest waitlisted booking (by `bookedAt`) when a confirmed spot is freed
   - Does not promote anything when the cancelled booking was itself waitlisted
   - Rejects cancellation by a non-owner, non-staff caller (`FORBIDDEN`)
   - Rejects double-cancellation (status already `cancelled`/`attended`/etc.)
3. **Authentication**
   - Login succeeds with correct credentials, fails with a generic message for both wrong
     password and unknown email (no user enumeration via message text)
   - Deactivated account is rejected after password verification (current behavior — see
     `behavior-inventory.md`'s note on this ordering)
   - Session lookup respects `expiresAt`
   - Logout deletes the session row server-side, not just the cookie
4. **Authorization boundaries**
   - Each procedure tier (`public`/`protected`/`staff`/`admin`) rejects a caller below its
     required tier with the correct TRPCError code
   - Ownership checks in `bookings.cancel`/`corporateBookings.cancel`/`reschedules.reschedule`
     reject a non-owner, non-staff caller

### P1 — high value, cover before/alongside the corresponding refactor candidate

5. **Rescheduling (`reschedules.reschedule`)**
   - Rejects inside the 4-hour cutoff
   - Rejects a target class with a different name
   - Rejects a target that's the same class, already started, cancelled, or already booked by
     this user
   - Carries over `creditsUsed` from the original booking without recharging
   - Cancels the original booking as part of the same operation
6. **Corporate booking (`corporateBookings.book`/`cancel`)**
   - Same shape as items 1-2, against `companies.creditPoolBalance` instead of membership credits,
     with the 24-hour window instead of 12
   - Rejects booking for a member not linked to an active company
7. **Membership plans (`plans.subscribe`)**
   - Correctly computes `endDate` from `durationDays`
   - Sets `creditsRemaining` from the plan's `classCredits` (999 sentinel preserved)
   - Always creates an immediately-`"paid"` payment row
8. **Payments (`payments.refund`/`markPaid`)**
   - Status-transition guards: `refunded` cannot transition to `paid`; `refund` requires current
     status `paid`
   - `refund` cascades to cancel the linked membership

### P2 — good coverage, lower risk of silent regression

9. **Admin reporting aggregates** (`admin.stats`, `classUtilisation`, `revenueByMonth`, etc.) —
   mostly straightforward `SUM`/`COUNT`/`GROUP BY`, lower branching complexity than the booking
   domain, but still worth a smoke test per procedure against known seed data to catch accidental
   regressions if/when #7 and #8 from `refactoring-candidates.md` are implemented (extracting the
   "how full is a class" helpers, splitting `admin.ts`).
10. **Notifications** (`broadcast` fan-out count, `unreadCount`/`markAllAsRead` correctness).
11. **Trainer availability CRUD** (`trainers.setAvailability` upsert semantics, day-of-week
    scoping).

## 5. What NOT to test (per the task's explicit guidance)

- Do not test implementation details (e.g. "this procedure calls `db.select` exactly once") —
  test observable input/output behavior only.
- Do not test the `admin.ts` reporting SQL's exact query shape — test that given known seed data,
  the returned numbers are correct.
- Do not write component-rendering snapshot tests for pages that are pure presentation with no
  branching logic (e.g. `/`, `/plans`) — low value, high maintenance cost.
- Do not add a real browser/E2E testing framework (Playwright/Cypress) as part of this effort —
  not currently justified by the task scope, and would be a new dependency requiring its own
  justification per the dependency policy.

## 6. The Schedule defect specifically

The root-caused defect (`documents/baseline.md` §8, `refactoring-candidates.md` #5) is a
**frontend query-key stability** bug, not covered by the router-level testing strategy above
(which doesn't exercise React Query at all). Once fixed, the most valuable regression guard is
not a unit test but the manual browser-DevTools verification already listed in `baseline.md` §10 —
confirming request count stabilizes after mount. If component-level testing is ever introduced
for the frontend (out of scope for this phase), a React Testing Library test asserting that
`classes.list`'s query key is stable across re-renders would be the direct regression guard for
this exact class of bug.

## 7. Recommended first test file (once implementation begins)

`src/server/routers/__tests__/bookings.test.ts` (or equivalent), covering P0 items 1-2 above
against a temporary seeded SQLite database, using `appRouter.createCaller()` with a hand-built
context (bypassing `createContext()`'s cookie-reading, since tests don't have real HTTP cookies —
constructing `{ db, user, token }` directly is sufficient and mirrors how `Context`'s type is
already defined in `src/server/trpc.ts:32`).

This is a recommendation for the implementation phase, not something built during this discovery
session (per the phase-13 instruction to determine current testing state, not add tests yet).
