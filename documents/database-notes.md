# Database Notes — FlexFit Studio

All facts below were gathered read-only, either from `src/db/schema.ts` directly or by querying
`flexfit.db` (via `@libsql/client`, `SELECT`/`PRAGMA` only — no writes, no schema changes).
**No schema modification was made or is proposed as part of the main refactor** — this document
records what exists and, separately, what *could* be improved in a future, explicitly-scoped
database change.

## 1. Engine and configuration

- SQLite, accessed via `@libsql/client` (`^0.14.0`), a libSQL-compatible driver — chosen because
  `drizzle.config.ts` targets `dialect: "turso"`, but the actual runtime connection
  (`src/db/index.ts:11`) points at a **plain local file** (`file:flexfit.db`), not a Turso/remote
  endpoint. "Turso dialect" here just means "libSQL wire-compatible" — there is no cloud
  dependency; this is a fully local, single-file database. Worth clarifying in onboarding docs
  since "turso" in the config can read as "requires a Turso account," which it does not.
- `PRAGMA foreign_keys` → `1` (**enforced**). Confirmed live.
- `PRAGMA journal_mode` → `delete` (the SQLite default rollback journal, not WAL). Fine for a
  single local process; would need reconsideration only if concurrent multi-process access were
  ever introduced (not the case today — one Next.js process owns the file).
- The database file is git-ignored (`*.db` in `.gitignore`) — never committed. Every environment
  must run `pnpm db:push && pnpm db:seed` locally to get a working database. There is no
  committed fixture/snapshot beyond the `seed.ts` script itself.

## 2. Tables (13, all defined in `src/db/schema.ts` via Drizzle's `sqliteTable`)

| Table | Row count (verified) | Purpose |
|---|---|---|
| `users` | 16 | admin/trainer/member accounts |
| `sessions` | 3 (grows with logins) | opaque bearer tokens for cookie auth |
| `membership_plans` | 6 | catalog (one inactive: "Legacy Founder Plan") |
| `memberships` | 12 | one row per user-plan subscription period |
| `classes` | 96 | scheduled class instances (not recurring templates — each is a concrete dated row) |
| `bookings` | 791 | member ↔ class join table with status/credits |
| `checkins` | 96 | physical check-in log, separate from booking status |
| `payments` | 12 | one row per plan purchase (or admin-recorded payment) |
| `notifications` | 5 | in-app inbox items |
| `trainer_availability` | 20 | per-trainer, per-day-of-week windows |
| `companies` | 2 | corporate accounts with a shared credit pool |
| `company_members` | 5 | user ↔ company link table |
| `corporate_bookings` | 0 | parallel booking table for corporate members (never seeded, only created at runtime) |
| `reschedules` | 0 | audit trail of reschedule operations (same — runtime-only) |

All primary keys are `integer().primaryKey({ autoIncrement: true })`. There is no
`sqlite_sequence` reset between reseeds — `db:reset` deletes the whole file, so IDs restart at 1
on a full reset, but a `db:seed` run alone (without `db:reset`) `DELETE`s rows rather than
dropping tables, which — combined with autoincrement's `sqlite_sequence` bookkeeping — means
re-running `db:seed` without `db:reset` does **not** guarantee IDs restart at 1 (SQLite's
autoincrement counter persists across `DELETE`s, only a full `DROP TABLE` or explicit
`sqlite_sequence` reset would). This is worth knowing if anything ever hardcodes an expected seed
ID (nothing currently does, based on this read).

## 3. Enums (all implemented as `text(..., { enum: [...] })`, i.e. CHECK-less string columns —
Drizzle enforces the TypeScript type at the ORM layer, but SQLite itself has **no CHECK constraint**
preventing an out-of-enum value from being written via raw SQL or a different client)

| Column | Values |
|---|---|
| `users.role` | `member`, `trainer`, `admin` |
| `memberships.status` | `active`, `expired`, `cancelled`, `frozen` (note: **`"frozen"` is declared but never set anywhere in the codebase** — no procedure writes it) |
| `bookings.status` / `corporate_bookings.status` | `booked`, `cancelled`, `attended`, `no_show`, `waitlisted` (note: **`"no_show"` is likewise declared and read by `admin.noShowList`, but no procedure ever transitions a booking to `no_show`** — seed data manually inserts a few `no_show` rows directly, but there is no runtime "mark as no-show" action anywhere) |
| `checkins.source` | `front_desk`, `kiosk`, `app` |
| `payments.method` | `card`, `cash`, `upi`, `transfer` |
| `payments.status` | `pending`, `paid`, `failed`, `refunded` (note: **`"failed"` is declared but never set anywhere in the codebase**) |
| `notifications.type` | `waitlist_promotion`, `class_cancelled`, `membership_expiring`, `announcement` (note: only `"announcement"` is ever inserted by running code — see `behavior-inventory.md`) |

This "declared-but-dead" enum-value pattern recurs four times (`frozen`, `no_show`,
`failed`, two notification types) — a genuine signal that either (a) these are intentional
scaffolding for features not yet built, or (b) the actions that should set them (admin freezing a
membership, marking a no-show, a failed payment webhook, waitlist-promotion/class-cancellation
notifications) were planned but never wired up. This needs a product decision, not a code guess.

## 4. Foreign keys

Confirmed via `PRAGMA foreign_key_list` on `bookings` (representative example): `membership_id →
memberships.id`, `user_id → users.id`, `class_id → classes.id`, all with `ON DELETE NO ACTION` /
`ON UPDATE NO ACTION` (SQLite's default — Drizzle's `.references()` here doesn't specify a
different behavior). This holds across the schema: no table declares cascade or set-null delete
behavior anywhere in `src/db/schema.ts`. In practice this is a non-issue today because **no code
path ever deletes a `users`, `classes`, or `memberships` row** — every "removal" in the app is a
soft status flip (`active: false`, `status: "cancelled"`, `cancelled: true`), except
`adminCompanies.unlinkMember`, which does hard-delete a `company_members` row (the only real
`DELETE` in the entire codebase besides `auth.logout`'s session delete and `trainers.ts`'s
availability delete/replace).

## 5. Indexes

Only two exist in the entire database, both incidental side effects of `.unique()` column
declarations in the schema, not deliberately added performance indexes:

- `users_email_unique` on `users.email`
- `sessions_token_unique` on `sessions.token`

**No index exists on any foreign key column** — `bookings.class_id`, `bookings.user_id`,
`bookings.status`, `classes.starts_at`, `classes.trainer_id`, `memberships.user_id`,
`memberships.status`, `checkins.booking_id`, `corporate_bookings.class_id`, etc. are all
unindexed. At the current seed scale (791 bookings, 96 classes) this has no observable
performance impact — SQLite will happily table-scan tables this small. It becomes relevant only
if the dataset grows substantially; documented here as a **possible future improvement**, not
something to act on now (per the task's explicit instruction to prefer application-level
refactoring over schema changes during this phase).

## 6. Nullable fields worth knowing

- `classes.trainer_id` is nullable — a class can have no assigned trainer (`classes.list` renders
  `"Unassigned"` for this case in `SchedulePage`).
- `bookings.membership_id` / `checkins.booking_id` are nullable — corporate check-ins
  (`corporateBookings.markAttended`) always insert `checkins.bookingId: null` by design (or
  by oversight — see `behavior-inventory.md`).
- `users.phone` is nullable.
- `bookings.cancelled_at` / `corporate_bookings.cancelled_at` are nullable, only set on
  cancellation.

## 7. Timestamps

Every timestamp column is `text(...)`, not a native SQLite `INTEGER`/`REAL` datetime type. Two
different string shapes coexist by convention (not enforced by the schema type system):
- Full ISO-8601 datetime strings (`classes.starts_at`, `bookings.booked_at`, etc.)
- Date-only `YYYY-MM-DD` strings (`memberships.start_date`/`end_date`), produced by
  `.toISOString().slice(0, 10)` in application code

Default-`CURRENT_TIMESTAMP` columns (`created_at` on most tables) are populated by **SQLite's own
`CURRENT_TIMESTAMP`**, which returns UTC in `YYYY-MM-DD HH:MM:SS` format (space-separated, no `T`,
no `Z`) — visibly different from the `T`-separated ISO strings the application code generates for
`starts_at`/`booked_at`/etc. (confirmed live: `users.created_at` returned as
`"2026-08-10 07:12:20"` in the login probe, versus `classes.startsAt` as
`"2026-08-10T18:00:00.000Z"`). Both parse correctly via `new Date(...)` in JavaScript, so this is
not currently causing bugs, but it is an inconsistent convention worth documenting before anyone
writes new date-comparison logic that assumes one shape or the other.

## 8. Query patterns observed

- **Correlated subqueries for counts** are the dominant pattern for "how many bookings does this
  class have" (`classes.list`, `admin.classUtilisation`) rather than a `GROUP BY`/join — readable,
  but as noted in `behavior-inventory.md` and `refactoring-candidates.md` #7, the exact status
  filter inside these subqueries **differs between call sites**, producing three different
  definitions of "how full is a class" across the codebase.
- **N+1-shaped reads**: `bookings.waitlisted` issues one extra query per waitlisted row via
  `Promise.all(...map(...))` to compute queue position, rather than a single windowed/ranked
  query; `TrainerSchedulePage`'s `ClassCard` issues two extra tRPC calls per rendered class.
  Neither is incorrect, both are inefficient at scale — not urgent at current seed volume.
- **No transactions anywhere in the codebase** *(discovery-phase finding).* Multi-step writes
  (e.g. `bookings.cancel`'s refund + waitlist-promotion, which touches `bookings` and
  `memberships` across up to three separate `UPDATE`/`SELECT` round-trips) were **not wrapped in
  a Drizzle transaction**. Under concurrent access this is a genuine race-condition risk (e.g. two
  simultaneous cancellations on the same class could both attempt to promote the same waitlisted
  booking), though libSQL's single-file, single-process nature and this app's low concurrency
  profile make it unlikely to surface in practice today. Flagged as a **P1 correctness concern**.
  **Update (implementation phase, P1-2):** `bookings.book`, `bookings.cancel`,
  `corporateBookings.book`, and `corporateBookings.cancel` are now each wrapped in
  `ctx.db.transaction(async (tx) => {...})` — see `documents/refactoring-decisions.md` for the
  implementation detail and `documents/refactoring-plan.md` for status. `plans.subscribe`
  (membership insert + payment insert) and `classes.cancel` (class update + cascading booking
  status update) still perform unwrapped multi-step writes — lower risk (no concurrent-race
  business impact identified for either: `plans.subscribe` only ever inserts new rows scoped to
  the calling user, and `classes.cancel` is a rare admin action) but not yet addressed; noted here
  for anyone picking up further transaction-safety work.

## 9. Seed script behavior (`src/db/seed.ts`)

- **Fully destructive**: deletes every table's contents, in FK-safe dependency order, before
  reinserting. Running `pnpm db:seed` against a database with real usage data would silently wipe
  it — there is no confirmation prompt or environment guard (e.g. no check that
  `NODE_ENV !== "production"`).
- Deterministic-ish: uses index-based modulo arithmetic (`i % 4`, `(ci * 5) % (capacity + 2)`,
  etc.) rather than a random seed, so re-running produces the same *shape* of data relative to
  "today" each time, but absolute dates shift forward with the calendar (`daysFromNow(n)` is
  relative to `new Date()` at seed time) — so class IDs/timestamps will differ between two seed
  runs on different days even though the row *counts* and *relative structure* stay identical.
  This matches the observed baseline (96 classes, 791 bookings) and is why the baseline
  verification in `baseline.md` §6 checked counts, not literal IDs.
- `db:reset` = delete the `.db` file + `db:push` + `db:seed` — the only way to get a truly clean
  autoincrement sequence from 1.

## 10. Possible future schema improvements (documented, NOT implemented)

These are recorded for completeness per the task's instruction to prefer
application-level refactoring; none of them should be acted on without a separate, explicitly
scoped database-migration task:

1. Add indexes on `bookings(class_id, status)`, `bookings(user_id, status)`,
   `classes(starts_at)`, `memberships(user_id, status, end_date)` — would meaningfully help once
   data volume grows beyond the current seed scale.
2. Consider `ON DELETE CASCADE` (or explicit application-level soft-delete-only policy,
   formalized) now that it's clear no code path ever hard-deletes a referenced row except
   `company_members` — making the intent explicit either way would remove ambiguity.
3. Normalize timestamp string format (`CURRENT_TIMESTAMP` default vs. application-generated ISO
   strings) to one shape.
4. Either wire up the dead enum values (`memberships.status = 'frozen'`, `bookings.status =
   'no_show'`, `payments.status = 'failed'`, the two unused notification types) to real code
   paths, or remove them from the schema if they're not planned — currently they're ambiguous.
5. Consider a real `DATETIME`/numeric timestamp column type if precise time-zone-safe comparisons
   ever become a correctness requirement beyond what ISO-string range comparisons already give.

None of the above are prerequisites for the application-level refactor described in
`refactoring-plan.md` — they are independent, lower-priority, and explicitly out of scope for now.
