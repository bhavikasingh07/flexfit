# Current Architecture — FlexFit Studio

This describes the architecture **as it exists today**, verified from source. It is a discovery
artifact, not a proposal (see `refactoring-plan.md` for proposed changes).

## 1. System shape

A single Next.js 15 App Router application serving both the UI and the API from one process.
There is no separate backend service, no external database server, and no third-party auth
provider.

```
Browser
  │
  │  HTTP (Next.js dev/prod server, single process, port 3000)
  ▼
Next.js App Router
  ├── Server Components (layout.tsx only — everything else is "use client")
  ├── Client Components (every page under src/app/**/page.tsx, NavBar, RescheduleModal)
  └── API Route: src/app/api/trpc/[trpc]/route.ts
        │
        ▼
      tRPC fetchRequestHandler
        │
        ▼
      appRouter (src/server/routers/_app.ts) — 12 sub-routers
        │
        ▼
      Drizzle ORM (src/db/index.ts) — synchronous-feeling query builder
        │
        ▼
      @libsql/client → flexfit.db (local SQLite file)
```

Every page is a client component that talks to the server exclusively through typed tRPC hooks
(`@trpc/react-query`) — there is no `fetch()`/REST anywhere in the frontend, and no server
components fetch data for initial render (no `getServerSideProps`/RSC data fetching pattern is
used; everything is client-side fetched post-hydration).

## 2. Frontend architecture

- **Root layout** (`src/app/layout.tsx`, Server Component) wraps every page in
  `<Providers>` (client) and a global `<NavBar>` (client).
- **`Providers`** (`src/app/providers.tsx`) constructs one `QueryClient`
  (`staleTime: 5000, retry: 1`) and one tRPC client (`httpBatchLink` pointed at `/api/trpc`,
  `superjson` transformer) per mount, stored in `useState` so they're stable across re-renders.
- **`NavBar`** (`src/components/NavBar.tsx`) is mounted on every route and independently queries
  `auth.me` and `notifications.unreadCount` (polled every 30s). It renders role-conditional links
  (member/trainer/admin) and is the only global piece of UI chrome.
- **Pages** (`src/app/**/page.tsx`) are one file per route, each independently calling whatever
  tRPC queries/mutations it needs — there is no shared page-level data-fetching abstraction, no
  route loaders, and no shared "requires role X" guard component. Role gating is done ad hoc,
  inline, per page (e.g. `if (user?.role !== "admin") return <p>Access denied...</p>;` repeated
  verbatim across `admin/attendance/page.tsx`, `trainer/schedule/page.tsx`, `kiosk/page.tsx`).
- **Only two shared components exist**: `NavBar` and `RescheduleModal`
  (`src/components/reschedule-modal.tsx`). Everything else — forms, tables, panels, stat tiles —
  is inlined per page with Tailwind utility classes and a small set of hand-rolled CSS classes
  (`.panel`, `.btn`, `.btn-primary`, `.input`, `.muted`) defined in `src/app/globals.css`.
- **No custom hooks exist.** Every page calls `trpc.<router>.<procedure>.useQuery/useMutation`
  directly; there is no `useBookings()`, `useAuth()`, etc.

## 3. Server architecture

- **`src/server/trpc.ts`** is the single source of truth for:
  - Context creation (`createContext`): reads the `flexfit_session` cookie, joins `sessions` →
    `users`, and checks `expiresAt` against `new Date()` to decide whether `ctx.user` is populated.
  - Procedure tiers, built by composing `.use()` middleware:
    - `publicProcedure` — no checks.
    - `protectedProcedure` — requires `ctx.user` to exist (throws `UNAUTHORIZED` otherwise).
    - `staffProcedure` — requires `ctx.user.role` to be `"admin"` or `"trainer"`.
    - `adminProcedure` — requires `ctx.user.role === "admin"`.
  - These tiers are **the entire authorization model**. There is no per-resource ownership
    middleware — ownership checks (e.g. "is this booking mine?") are done manually, inline, inside
    individual procedure bodies (see `bookings.ts` `cancel`, `reschedules.ts` `reschedule`).
- **`src/server/routers/*.ts`** — 12 files, one per domain, each exporting a `router({...})` with
  Zod-validated inputs. See `server-router-map.md` for the full per-router breakdown.
- **No service/domain layer exists.** Business logic (credit math, waitlist promotion, refund
  eligibility windows, capacity checks) is written directly inside the `.mutation()`/`.query()`
  callback bodies, interleaved with the Drizzle calls that implement it. There is no boundary
  between "decide what should happen" and "persist it."
- **No repository/data-access layer exists.** Every router file imports `drizzle-orm` operators
  (`eq`, `and`, `sql`, etc.) directly and builds its own queries against the schema tables. The
  same conceptual query (e.g. "count of confirmed bookings for a class") is independently
  re-implemented in at least three places with slightly different status filters (see
  `refactoring-candidates.md` #7).

## 4. Database architecture

- SQLite via `@libsql/client`, accessed through `drizzle-orm/libsql`. One shared `client`/`db`
  instance (`src/db/index.ts`), memoized on `globalThis` in non-production to survive Next.js dev
  hot-reload.
- 13 tables, defined with Drizzle's `sqliteTable` in `src/db/schema.ts`. All primary keys are
  auto-incrementing integers; all timestamps are stored as ISO-8601 **text**, not native SQLite
  datetime types (Drizzle's `text("...")` columns with `default(sql\`CURRENT_TIMESTAMP\`)`), which
  is why so many procedures do string-range comparisons (`gte`, `lte`) or `sql\`... >= ...\`` on
  what are conceptually dates.
- No explicit indexes beyond the two implied by `.unique()` (`users.email`, `sessions.token`).
  Foreign keys are declared with `.references()` and are enforced (`PRAGMA foreign_keys = 1`
  confirmed), but there is no `ON DELETE CASCADE`/`SET NULL` behavior specified anywhere — all
  foreign keys default to `NO ACTION`.
- Full detail in `database-notes.md`.

## 5. API architecture (tRPC)

- Single catch-all Next.js Route Handler, `src/app/api/trpc/[trpc]/route.ts`, delegates
  everything to `fetchRequestHandler` from `@trpc/server/adapters/fetch`.
- Transport is HTTP GET (queries, batched) / POST (mutations), using tRPC's `httpBatchLink` on the
  client, meaning multiple queries fired within the same render tick are coalesced into a single
  HTTP round-trip (verified directly: `auth.me` + `notifications.unreadCount` + `classes.list` all
  arrive in one `GET .../auth.me,notifications.unreadCount,classes.list?batch=1&input=...` call).
- `superjson` is the transformer on both client (`providers.tsx`) and server (`trpc.ts`), which is
  why `Date`-shaped and other non-JSON-native values survive the wire without manual
  serialization — in practice almost all date fields in this schema are stored/returned as plain
  strings already, so superjson's date-handling isn't heavily exercised, but it is configured.
- There is exactly one API surface — no REST endpoints, no separate webhook handlers, no
  server actions.

## 6. Authentication architecture

- Custom, no third-party library. `src/lib/password.ts` hashes with Node's built-in
  `scrypt` (`scryptSync`, 32-byte key, random 16-byte hex salt, stored as `"<salt>:<hash>"`), and
  verifies with `timingSafeEqual` — a reasonable, dependency-free implementation.
- Sessions are opaque random tokens (`randomBytes(32).toString("hex")`), stored server-side in the
  `sessions` table with a 30-day (`SESSION_DAYS`) expiry, set as an `httpOnly`, `SameSite=lax`
  cookie named `flexfit_session` (`src/server/trpc.ts:8`, `src/server/routers/auth.ts:15,54-58`).
- Logout deletes the session row (not just the cookie) — no orphaned server-side sessions on
  logout (`src/server/routers/auth.ts:103-110`).
- **Session lookup is not indexed beyond `sessions.token`'s unique index**, which is exactly the
  column looked up on every single request (`createContext`, `src/server/trpc.ts:17-22`) — this
  is actually well-covered by the existing unique index, so no concern there.

## 7. Authorization architecture

Purely role-tier based (`public` / `protected` / `staff` / `admin`), applied per-procedure at
router-definition time. Two structural gaps observed (documented, not fixed):

1. **No ownership middleware.** "Is this the caller's own resource?" is checked manually and
   inconsistently — present and correct in `bookings.cancel`/`corporateBookings.cancel`/
   `reschedules.reschedule`, but the `trainers.ts` router has no equivalent for
   `checkAvailability`'s `input.trainerId` (a trainer can query another trainer's availability by
   passing an arbitrary ID).
2. **No `trainerProcedure` tier**, despite `trainers.ts` needing "is this user a trainer" checks
   in four separate procedure bodies (`upcomingClasses`, `availability`, `setAvailability`,
   `removeAvailability`) — each repeats the identical
   `if (ctx.user.role !== "trainer") throw new TRPCError(...)` block. `staffProcedure` and
   `adminProcedure` exist as `trpc.ts` middleware for exactly this purpose, but `trainerProcedure`
   was never added, so the pattern was duplicated by hand instead.

## 8. Validation architecture

Zod schemas are defined **inline**, per-procedure, in `.input(z.object({...}))` calls — there is
no shared schema library, no schema reuse between e.g. `classes.create`'s input and
`classes.update`'s input (`update`'s fields are independently redeclared as `.optional()`
variants of `create`'s, rather than derived with `.partial()`). This is a duplication point, not
a validation gap — every mutation does have Zod validation.

## 9. Key data-flow traces (verified from source)

### 9.1 Login

```
LoginPage (src/app/login/page.tsx)
  → trpc.auth.login.useMutation()
    → POST /api/trpc/auth.login
      → authRouter.login (src/server/routers/auth.ts:20-62)
        → Zod: { email, password }
        → SELECT users WHERE email = ?           (case-insensitively normalized client-side)
        → verifyPassword() (scrypt + timingSafeEqual)
        → if !active → TRPCError FORBIDDEN
        → INSERT sessions (token, expiresAt = now+30d)
        → cookies().set("flexfit_session", token, { httpOnly, sameSite: lax, expires })
        → return { id, name, role }               (safe — no passwordHash)
  ← onSuccess: utils.invalidate() (clears entire query cache) → router.push("/dashboard")
```

### 9.2 Schedule page (see `baseline.md` §8 and `behavior-inventory.md` for the defect analysis)

```
SchedulePage (src/app/schedule/page.tsx)
  → trpc.classes.list.useQuery({ from: new Date().toISOString() })   ← unstable input, see defect
    → GET /api/trpc/classes.list?input=...
      → classesRouter.list (src/server/routers/classes.ts:8-52)
        → Zod: { from?, to?, includeCancelled? } all optional
        → SELECT classes LEFT JOIN users (trainer) WHERE startsAt >= from AND cancelled = false
          + correlated subquery: COUNT(bookings WHERE classId = classes.id AND status='booked')
        → map: spotsLeft = max(0, capacity - booked), full = booked >= capacity
  ← React Query: because the input value differs every render, this never stabilizes into a
    single cached "success" state the component can settle on — see baseline.md §8.
```

### 9.3 Booking a class (member)

```
SchedulePage "Book" button
  → trpc.bookings.book.useMutation({ classId })
    → POST /api/trpc/bookings.book
      → bookingsRouter.book (src/server/routers/bookings.ts:67-156), protectedProcedure
        → load class by id → 404 if missing, 400 if cancelled, 400 if already started
        → check for an existing booked/waitlisted row for (class, user) → 409 if found
        → activeMembershipFor(ctx.db, ctx.user.id) → 403 if none
        → unlimited = creditsRemaining >= 999 (UNLIMITED_CREDITS sentinel)
        → 403 if !unlimited && creditsRemaining < class.creditCost
        → COUNT bookings WHERE classId=? AND status='booked' → isFull = count >= capacity
        → INSERT booking (status = isFull ? "waitlisted" : "booked",
                           creditsUsed = isFull ? 0 : creditCost)
        → if booked && !unlimited: UPDATE memberships SET creditsRemaining -= creditCost
  ← onSuccess: invalidate classes.list + bookings.mine → UI refetches (subject to the same
    unstable-key issue for classes.list described above)
```

### 9.4 Cancelling a booking (with waitlist promotion)

```
DashboardPage / WaitlistPage "Cancel" button
  → trpc.bookings.cancel.useMutation({ bookingId })
    → bookingsRouter.cancel (src/server/routers/bookings.ts:158-255), protectedProcedure
      → load booking + joined class → 404 if missing
      → isOwner = booking.userId === ctx.user.id; isStaff = admin|trainer → 403 if neither
      → 400 if status not in (booked, waitlisted)
      → refundable = hoursUntil(class.startsAt) >= 12 (FREE_CANCELLATION_HOURS) && creditsUsed>0
      → UPDATE booking SET status='cancelled', cancelledAt=now
      → if refundable: UPDATE membership creditsRemaining += creditsUsed (capped by unlimited check)
      → if the cancelled booking's prior status was "booked" (a confirmed spot just freed up):
          → SELECT oldest waitlisted booking for this class ORDER BY bookedAt ASC
          → promote it: UPDATE status='booked', creditsUsed = class.creditCost
          → deduct creditCost from that member's membership (if not unlimited)
  ← returns { ok, refunded }
```

### 9.5 Corporate booking (parallel system)

Structurally identical to 9.3/9.4 but against `corporateBookings` + `companies.creditPoolBalance`
instead of `bookings` + `memberships.creditsRemaining`, with a 24-hour
(`CORPORATE_FREE_CANCELLATION_HOURS`) refund window instead of 12. See
`server-router-map.md` and `refactoring-candidates.md` #1 for the duplication this implies.

## 10. Where responsibilities currently live (summary)

| Responsibility | Currently lives in |
|---|---|
| Routing / transport | `src/app/api/trpc/[trpc]/route.ts`, `src/server/trpc.ts` |
| AuthN | `src/server/trpc.ts` (`createContext`), `src/lib/password.ts` |
| AuthZ (role tier) | `src/server/trpc.ts` (procedure builders) |
| AuthZ (ownership) | Inline per-procedure, inconsistent (see §7) |
| Input validation | Inline Zod schemas per procedure |
| Business rules (credits, waitlists, refund windows) | Inline inside router procedure bodies |
| Data access | Inline Drizzle calls inside router procedure bodies (no repository layer) |
| Formatting (money/dates) | `src/lib/format.ts` (the one genuinely well-factored shared module) |
| UI state / role gating | Inline per page component |

This "everything inline in the router procedure" pattern is consistent across all 12 routers — it
is not a one-off shortcut in a single file, it is the architecture. Any refactor should treat it
as a systemic pattern to address deliberately (see `refactoring-plan.md`), not a per-file cleanup.
