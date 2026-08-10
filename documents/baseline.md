# Baseline Report — FlexFit Studio

Discovery/documentation artifact. No application source, database schema, or dependencies were
modified to produce this document. All commands below were run read-only against the
already-seeded database and the already-running dev server.

## 1. Repository identity

| Field | Value |
|---|---|
| Project | `flexfit-studio` |
| Remote | `https://github.com/Rahul-Callus/flexfit-studio.git` |
| Working directory | `HR-Drive-Hackathon/flexfit-studio` (the parent `HR-Drive-Hackathon` folder is not itself a git repo) |
| Active branch | `main` |
| Safety branch | `backup-original` — present, untouched, verified via `git branch -a` |
| Tracking | `main` up to date with `origin/main` |
| Working tree | Clean (`git status` → "nothing to commit, working tree clean") at the start of this task |

## 2. Commit baseline

```
c33f54c Add README with setup instructions
9d27aea Add documents folder
4425b7b self-serve reschedule + waitlist page
b0af75b Corporate memberships and class packs
5475556 kiosk check-in + attendance view
7b4a4cd trainer availability + admin revenue reports
c311f27 Add notifications + admin announcements
e95e44f Initial FlexFit Studio build
```

`HEAD` at the time of this discovery = `c33f54c`. All findings in `documents/` describe the
application at this commit.

## 3. Technology stack (verified against `package.json`, not assumed)

| Concern | Package | Declared version |
|---|---|---|
| Framework | `next` | `^15.1.0` (App Router) |
| UI | `react` / `react-dom` | `^19.0.0` |
| Language | `typescript` | `^5.7.2`, `strict: true` |
| API layer | `@trpc/server`, `@trpc/client`, `@trpc/react-query` | `^11.0.0` |
| Data fetching | `@tanstack/react-query` | `^5.62.0` |
| ORM | `drizzle-orm` | `^0.38.0` |
| DB driver | `@libsql/client` | `^0.14.0` (SQLite-compatible, local file `flexfit.db`) |
| Migrations/tooling | `drizzle-kit` | `^0.30.0` |
| Validation | `zod` | `^3.24.1` |
| Serialization | `superjson` | `^2.2.1` (used as the tRPC transformer, enables Date objects etc. across the wire) |
| Styling | `tailwindcss` | `^3.4.17` + hand-written CSS variables in `src/app/globals.css` |
| Test runner | `vitest` | `^2.1.8` (configured, **zero test files exist**) |
| Script runner | `tsx` | `^4.19.2` (used for `db:seed`) |
| Package manager | `pnpm` | workspace defined via `pnpm-workspace.yaml` |

Installed/actual tool versions in this environment (not just declared ranges):

- Node: `v24.13.0`
- pnpm: `11.21.0`

No `.env` / `.env.local` files exist. The only environment override read by the app is
`DB_FILE` (`src/db/index.ts:11`), which is unset — the app defaults to `file:flexfit.db`.

## 4. Setup commands (as already run per task briefing, re-verified read-only)

```
pnpm install     # already done — node_modules present
pnpm db:push     # already done — schema matches src/db/schema.ts (see §6)
pnpm db:seed     # already done — row counts verified independently (see §6)
pnpm dev         # already running — see §7
```

## 5. Available scripts (`package.json`)

| Script | Command | Status |
|---|---|---|
| `dev` | `next dev` | Running (see §7) |
| `build` | `next build` | **Not run** — see §5.1 |
| `start` | `next start` | Not applicable (no build) |
| `lint` | `next lint` | **Not run** — see §5.2 |
| `db:push` | `drizzle-kit push` | Already applied |
| `db:seed` | `tsx src/db/seed.ts` | Already applied |
| `db:reset` | delete db file, then push + seed | Not run (destructive; not needed, DB already in known-good state) |
| `test` | `vitest run` | Run — see §5.3 |

### 5.1 Build

`pnpm build` was **deliberately not run**. The dev server (`next dev`) is currently active on
port 3000 (see §7), and the project README explicitly warns:

> "Don't run `pnpm build` while `pnpm dev` is running. The build writes over the directory the
> dev server is using and the app starts throwing `MODULE_NOT_FOUND`."

Running a production build is listed under **items requiring manual verification** (§10) — it
should be run in a separate checkout or after stopping the dev server.

### 5.2 Lint

`pnpm lint` was **deliberately not run**. There is no ESLint config file anywhere in the repo and
`eslint` is not a declared dependency in `package.json`. `next lint`'s first-run behavior is to
interactively offer to install and scaffold ESLint config, which would modify `package.json` and
install a new dependency — both out of scope for a read-only discovery phase and against the
"don't install dependencies unless necessary" policy for this task. This is documented as a gap,
not silently worked around.

### 5.3 Test

```
$ npx vitest run
include: **/*.{test,spec}.?(c|m)[jt]s?(x)
No test files found, exiting with code 1
```

Confirmed: Vitest is wired up and functional (it starts, resolves config, scans the tree), but
**zero test files exist in the repository**. `pnpm test` currently exits non-zero on a totally
clean checkout — this is itself worth knowing before wiring up CI later.

### 5.4 Typecheck

```
$ npx tsc --noEmit
(no output, exit 0)
```

TypeScript compiles clean under `strict: true`. No type errors anywhere in `src/`.

## 6. Database setup — verified independently

Row counts queried directly against `flexfit.db` via `@libsql/client` (read-only, no `SELECT *`
mutation, no writes):

| Table | Count | Matches reported baseline? |
|---|---|---|
| `users` | 16 | ✅ (1 admin + 3 trainers + 12 members) |
| `sessions` | 3 | (not part of original baseline claim — expected to grow as logins happen; 3 present from prior manual testing + this discovery's own login probe) |
| `membership_plans` | 6 | ✅ |
| `memberships` | 12 | ✅ |
| `classes` | 96 | ✅ |
| `bookings` | 791 | ✅ |
| `checkins` | 96 | ✅ |
| `payments` | 12 | (not in the original claim list, but consistent with 12 memberships × 1 payment each) |
| `notifications` | 5 | ✅ |
| `trainer_availability` | 20 | (not in original claim list; consistent with seed.ts inserting 20 rows) |
| `companies` | 2 | (seed data, not in original claim list) |
| `company_members` | 5 | (seed data) |
| `corporate_bookings` | 0 | Expected — seed.ts never inserts into this table, only runtime bookings would |
| `reschedules` | 0 | Expected — same reasoning |

**Conclusion: the reported seed baseline (16/6/12/96/791/96/5) is confirmed accurate** against
the live database file. No seeded-data anomaly exists.

Schema-level facts (see `documents/database-notes.md` for full detail):
- Foreign key enforcement is **ON** (`PRAGMA foreign_keys` → `1`).
- Only two indexes exist in the entire database, both incidental to `.unique()` column
  constraints: `users_email_unique`, `sessions_token_unique`. No indexes exist on any foreign key
  column (`bookings.class_id`, `bookings.user_id`, `bookings.status`, `classes.starts_at`, etc.).
- `flexfit.db` is git-ignored (`*.db` in `.gitignore`) — the database is never committed; every
  environment must run `db:push` + `db:seed` locally.

## 7. Runtime status

A `next dev` process was found already listening on port 3000 (PID 17664, confirmed via
`netstat -ano`). This discovery session did **not** start or stop that process. Instead of adding
new instrumentation to the code, the running server was probed directly over HTTP to verify
backend behavior without touching any files:

- `GET /api/trpc/classes.list?input=...` → `200`, valid JSON, real seeded class data returned.
- `POST /api/trpc/auth.login` with `rahul.k@example.com` / `member123` → `200`, valid session
  cookie issued, matches README's documented demo credentials.
- A batched `GET /api/trpc/auth.me,notifications.unreadCount,classes.list?batch=1&...` request
  (replicating exactly what the browser sends when `/schedule` mounts, with the session cookie
  attached) → `200`, all three sub-results returned correctly and quickly.

**This proves the server, database, tRPC transport, and superjson serialization are all working
correctly** for the exact request shape the Schedule page issues. This fact directly informed the
root-cause conclusion in §8.

## 8. Manual observation: Schedule page stuck on "Loading schedule..."

**Status: root cause identified from source, high confidence.** Full detail, evidence, and the
mechanism are documented in `documents/behavior-inventory.md` under "Schedule — class listing" and
in `documents/refactoring-candidates.md` (candidate #5). Summary:

- `src/app/schedule/page.tsx:9-11` calls:
  ```ts
  const { data: classes, isLoading } = trpc.classes.list.useQuery({
    from: new Date().toISOString(),
  });
  ```
  A brand-new `Date` (and therefore a brand-new millisecond-precision string) is computed **on
  every render**, and passed directly as the query input.
- TanStack Query derives its cache key from the literal input value. Because the value changes on
  every render, every render is treated as an entirely new, never-before-seen query — there is no
  cache hit, `staleTime` (5000ms, set in `src/app/providers.tsx:13`) never applies, and a fresh
  fetch is dispatched every time.
- Each successful fetch triggers a state update (`setData`) → causes React to re-render the
  component → the component body runs again → computes yet another new timestamp → registers
  another brand-new query key → returns to the pending state → fetches again → ad infinitum.
- Because local SQLite queries resolve in single-digit milliseconds (confirmed via direct HTTP
  probing, §7), this loop can spin far faster than a human can perceive a "success" frame. The UI
  visually reads as permanently stuck on the `isLoading` branch
  (`src/app/schedule/page.tsx:20`: `if (isLoading) return <p>Loading schedule...</p>;`), even
  though the network layer is technically succeeding on every single request.
- This is a well-established TanStack Query anti-pattern (unstable/non-memoized query input →
  perpetual refetch loop), not a framework bug.

**Why the Dashboard works but Schedule doesn't:** `src/app/dashboard/page.tsx` calls
`trpc.bookings.mine.useQuery({ includePast: false })` — a new object *reference* every render, but
its **serialized value** (`{"includePast":false}`) never changes, so TanStack Query correctly
treats it as the same cached query across renders. `classes.list`'s input is the odd one out
because its value (not just its reference) changes every render.

**Second occurrence of the same pattern:** `src/components/reschedule-modal.tsx:30-37` calls
`trpc.classes.list.useQuery({ from: new Date().toISOString() }, { enabled: isOpen })` — identical
defect, gated by `enabled: isOpen` so it only manifests while the reschedule modal is open, making
it less immediately visible but equally real.

This is classified as a **pre-existing defect in the current codebase**, not something introduced
by this discovery session, not a seeded-data issue, not an auth/session issue, not a database
issue, and not a serialization issue. No source files were changed to reach this conclusion — the
diagnosis rests on (a) direct source inspection of the two call sites, (b) contrasting them against
every other `useQuery` call site in the app (grepped, none other has this shape), and (c) live
HTTP probing proving the backend itself is not at fault.

**What was not verified:** an actual browser DevTools Network-tab capture showing the rapid
repeated `GET /api/trpc/classes.list` requests while `/schedule` is open. No browser-automation
tool (Playwright/Puppeteer) is installed in this project and installing one was judged out of
scope for a read-only discovery phase. This is listed under "items requiring manual verification"
(§10) as the recommended confirmation step — open `/schedule` in a browser with DevTools Network
tab open and observe request volume over a few seconds.

## 9. Known limitations (structural, not necessarily bugs)

- No ESLint configuration — style/quality issues are not machine-checked.
- No test suite at all — `vitest` is wired up but empty.
- No CI configuration found (no `.github/workflows` directory).
- No `.env.example` — the only configurable value (`DB_FILE`) is undocumented outside the source.
- The database file is local-only (git-ignored), so there's no seed/fixture snapshot checked into
  version control beyond the `seed.ts` script itself.

## 10. Items requiring manual verification (cannot be confirmed from static/read-only inspection)

1. `pnpm build` production build success — not run (dev server was active; see §5.1).
2. Browser DevTools Network-tab confirmation of the Schedule infinite-refetch loop (§8).
3. `next lint` output, once ESLint is deliberately added (out of scope here — would modify
   `package.json`).
4. Actual UI behavior of the reschedule modal's identical `classes.list` unstable-key issue
   (§8) while open for an extended period — does it visibly flicker, spike CPU, or generate
   excessive requests in practice?
5. Whether the `passwordHash` exposure via `auth.me` (see `documents/refactoring-candidates.md`
   #2 and `documents/behavior-inventory.md`) is visible in the browser's Network tab / React
   Query cache during a real session — confirmed via direct HTTP probing in this discovery, but
   worth a human eyeballing DevTools directly for the assignment write-up.

## 11. Pre-existing issues vs. refactoring findings — explicit separation

**Pre-existing defects in current behavior (do not "fix" without a separate implementation
instruction):**
- Schedule page infinite-refetch loop (§8).
- Reschedule modal same defect while open.
- `auth.me` returns the full `users` row including `passwordHash` to the client on every
  authenticated page load (see `documents/refactoring-candidates.md` #2 — flagged
  **HIGH PRIORITY / SECURITY FINDING**).
- `bookings.markAttended` / `corporateBookings.markAttended` perform no server-side eligibility
  check (expired membership, zero credits) — the kiosk UI computes and enforces this client-side
  only (`src/app/kiosk/page.tsx:50-54`, disables the button), but the tRPC procedure itself does
  not re-verify it, so a direct API call could check in an ineligible member.
- Three different, subtly inconsistent definitions of "how full is a class" exist across
  `classes.list` (`status = 'booked'`), `admin.classUtilisation`
  (`status in ('booked','attended')`), and `bookings.book`'s own count query
  (`status = 'booked'`) — see `documents/refactoring-candidates.md` #7.

**Refactoring findings (structure/maintainability, not behavior bugs):** see
`documents/refactoring-candidates.md` in full — duplicated booking/cancellation logic between
personal and corporate flows, duplicated `hoursUntil`/`activeMembershipFor` helpers, business logic
embedded directly in tRPC procedure bodies, repeated manual trainer-role checks instead of a
`trainerProcedure` middleware, a 269-line "God router" (`admin.ts`) mixing nine unrelated reporting
queries, and weak (`any`-typed) props in `src/app/admin/companies/[id]/page.tsx`.

No code was changed to produce this report.
