# Behavior Inventory — FlexFit Studio

Every entry below reflects what the code **currently does**, verified by reading the source cited.
Verification status is called out explicitly per entry — nothing is marked "confirmed" without a
concrete reason. This is the reference point future refactoring work must not silently deviate
from.

Legend: **CONFIRMED FROM SOURCE** (read and traced in code) · **CONFIRMED BY TEST** (none exist —
never used in this document) · **CONFIRMED MANUALLY** (observed running, this session or per the
task briefing) · **NEEDS MANUAL VERIFICATION** (plausible from source, not exercised live)

---

## AUTHENTICATION

### Login
- Role: public (unauthenticated)
- Preconditions: none
- Input: `{ email: string (email format), password: string (min 1) }`
- Validation: Zod on shape only; no rate limiting, no lockout after failed attempts
- Business rules: email is lowercased+trimmed before lookup; generic "Email or password is
  incorrect" error for both unknown-email and wrong-password (no user enumeration via message
  text); deactivated accounts (`users.active = false`) rejected with a distinct `FORBIDDEN`
  message *after* password verification succeeds (so a disabled account still leaks "your
  password was correct" via a different error message — see `refactoring-candidates.md`)
- DB interaction: `SELECT users WHERE email=?`; on success `INSERT sessions`
- Output: `{ id, name, role }` (passwordHash correctly excluded here)
- UI result: redirect to `/dashboard`, full query-cache invalidation
- Error behavior: mutation `.error.message` rendered inline on the login form
- Edge cases: session expiry is 30 days fixed (`SESSION_DAYS`), not configurable, not "remember
  me" gated
- Source: `src/server/routers/auth.ts:20-62`, `src/app/login/page.tsx`
- **Verification status: CONFIRMED FROM SOURCE + CONFIRMED MANUALLY** (rahul.k@example.com /
  member123 login succeeded, both via the task's manual baseline and this session's HTTP probe)

### Logout
- Role: any authenticated user
- Business rule: deletes the session row server-side (not just the cookie) — old token cannot be
  replayed after logout
- Source: `src/server/routers/auth.ts:103-110`
- **Verification status: CONFIRMED FROM SOURCE**

### Register
- Role: public
- Input: `{ email, password (min 6), name (min 1), phone? }`
- Business rules: duplicate email → `CONFLICT`; new users are always created with
  `role: "member"` (no self-service trainer/admin signup, correctly)
- Output: `{ id, name }`
- Source: `src/server/routers/auth.ts:64-101`
- **Verification status: CONFIRMED FROM SOURCE** (no `/register` page exists in the frontend —
  this procedure is implemented server-side but has **no UI entry point**; only reachable via
  direct API call today)

### Session retrieval (`auth.me`)
- Role: public procedure, but meaningful only when a valid session cookie is present
- Business rule: session considered valid only if `expiresAt > now`
- **Behavior finding:** returns the **entire** `ctx.user` row, including `passwordHash`, to the
  client verbatim (`src/server/routers/auth.ts:18`: `me: publicProcedure.query(({ ctx }) => ctx.user)`).
  Confirmed live: a batched request as `rahul.k@example.com` returned
  `"passwordHash":"2554a3a0894bcc3fc5ba5e1066e7fba6:c77..."` in the JSON body. This procedure is
  called on **every page** via `NavBar`. Flagged **HIGH PRIORITY / SECURITY FINDING** — see
  `refactoring-candidates.md` #2.
- Source: `src/server/routers/auth.ts:18`, `src/server/trpc.ts:10-30`
- **Verification status: CONFIRMED FROM SOURCE + CONFIRMED MANUALLY** (reproduced via direct HTTP
  probe this session)

### Unauthorized access
- `protectedProcedure` throws `UNAUTHORIZED` when `ctx.user` is null; `staffProcedure`/
  `adminProcedure` throw `FORBIDDEN` for wrong role. Enforced server-side for every gated
  procedure — confirmed no procedure skips its declared tier.
- **Verification status: CONFIRMED FROM SOURCE** (`src/server/trpc.ts:39-58`, cross-checked
  against all 12 router files)

---

## MEMBERS

### Member profile (self)
- Role: any authenticated user
- Returns: own membership (most recent by `endDate`), classes-attended count, role — **does not**
  leak `passwordHash` here (uses a targeted `.select({...})` in `bookings`/`memberships`, and
  spreads only specific `ctx.user` fields, not the raw row)
- Source: `src/server/routers/members.ts:8-41`
- **Verification status: CONFIRMED FROM SOURCE + CONFIRMED MANUALLY** (dashboard loaded correctly
  for rahul.k@example.com per baseline observation)

### Member search / lookup (staff)
- Role: staff (admin or trainer)
- `search`: `LIKE` match on name/email, returns safe field subset (no passwordHash)
- `byId`: returns full membership history; explicitly destructures out `passwordHash`
  (`const { passwordHash: _omit, ...safe } = user;`) — **this is the pattern `auth.me` should
  also use and doesn't**
- `lookupByEmailOrPhone`: used by the kiosk; requires the matched user to have `role === "member"`
  or throws `NOT_FOUND` (i.e., staff cannot kiosk-lookup another staff account by this path)
- Source: `src/server/routers/members.ts:59-161`
- **Verification status: CONFIRMED FROM SOURCE**

### Set active / set role (admin)
- Role: admin only
- No self-protection: an admin can deactivate their own account or demote themselves to
  `"member"` via `setActive`/`setRole` — no guard against self-lockout
- Source: `src/server/routers/members.ts:112-132`
- **Verification status: CONFIRMED FROM SOURCE — NEEDS MANUAL VERIFICATION** for the practical
  self-lockout scenario

---

## MEMBERSHIP PLANS

### List plans
- Role: public
- Inactive plans (e.g. seeded "Legacy Founder Plan") filtered out unless `includeInactive: true`
  is passed — the public `/plans` page never passes it, so inactive plans are correctly hidden
  from members but remain visible to any caller who passes the flag explicitly (no server-side
  enforcement that only admins can see inactive plans — `list` is `publicProcedure`)
- Source: `src/server/routers/plans.ts:13-19`
- **Verification status: CONFIRMED FROM SOURCE**

### Subscribe
- Role: authenticated
- Business rules: plan must be `active`; creates a new `memberships` row starting today, ending
  `today + durationDays`; `creditsRemaining` set to the plan's `classCredits` (999 sentinel for
  "unlimited" plans); **always creates a `payments` row with `status: "paid"` immediately** — there
  is no pending/processing payment state for self-service subscriptions (unlike admin-recorded
  payments, which can be `"pending"` per seed data)
- **Behavior note:** subscribing does **not** check for or cancel/supersede an existing active
  membership — a member can stack multiple concurrent `active` memberships. `members.profile` and
  `bookings.book`'s `activeMembershipFor()` both pick "the one with the latest `endDate`" via
  `ORDER BY endDate DESC LIMIT 1`, so a stacked older membership's leftover credits become
  unreachable/orphaned rather than merged. This is existing behavior, not something to silently
  "fix."
- Source: `src/server/routers/plans.ts:21-70`
- **Verification status: CONFIRMED FROM SOURCE — NEEDS MANUAL VERIFICATION** (the stacking
  scenario was not exercised live)

---

## CLASSES

### List / schedule
- Role: public
- Filters: `from`/`to` (string range on `startsAt`), `includeCancelled` (default false)
- Computed fields: `booked` (correlated subquery, `status='booked'` only — does **not** count
  `'attended'`), `spotsLeft = max(0, capacity - booked)`, `full = booked >= capacity`
- Source: `src/server/routers/classes.ts:8-52`
- **Verification status: CONFIRMED FROM SOURCE + CONFIRMED MANUALLY** (direct HTTP probe this
  session returned correct, well-formed data — see `baseline.md` §7). **UI consumption is
  defective** — see the Schedule Page entry below.

### Class detail (byId)
- Role: public; returns full roster (member name + email) to **any caller**, not just staff —
  `classes.byId` is `publicProcedure` and joins `users` for every booking row. This means class
  rosters (member names + emails) are visible to unauthenticated callers who know a class ID.
  Flagged as a finding — see `refactoring-candidates.md`.
- Source: `src/server/routers/classes.ts:54-79`
- **Verification status: CONFIRMED FROM SOURCE**. There is no frontend page that renders
  `classes.byId` today (no `/schedule/[id]` route exists), so this is currently unreachable via
  the UI but is fully callable directly against the API.

### Create / update / cancel
- Role: `create`/`update` = staff (admin or trainer — **any** trainer, not just the class's
  assigned trainer); `cancel` = admin only
- `cancel` also cascades: all `booked` bookings for that class flip to `cancelled` — but **does
  not refund credits or notify affected members** (no credit restoration logic, no
  `notifications` insert on cancellation, despite a `notifications.type` enum value
  `"class_cancelled"` existing specifically for this)
- Source: `src/server/routers/classes.ts:81-155`
- **Verification status: CONFIRMED FROM SOURCE.** The absence of credit refund / notification on
  admin-cancelled classes is a real behavioral gap worth flagging (business-rule inconsistency:
  a *member-initiated* cancellation within the free window refunds credits; an
  *admin-initiated* class cancellation does not refund anyone, ever) — documented here as
  existing behavior, not silently changed.

---

## SCHEDULE PAGE (frontend) — see `baseline.md` §8 for full root-cause writeup

- Role: public page, booking action requires auth
- Feature: renders `classes.list` results with a Book/Join-waitlist button per class
- **Defect: CONFIRMED FROM SOURCE.** `src/app/schedule/page.tsx:9-11` passes
  `{ from: new Date().toISOString() }` as the query input, recomputed on every render, which
  defeats TanStack Query's caching and produces a self-sustaining refetch loop that keeps
  `isLoading` true indefinitely from the user's perspective — see `baseline.md` §8 for the full
  mechanism, ruled-out alternative causes, and the direct HTTP evidence that the backend itself
  responds correctly and quickly for this exact query.
- Classification: **confirmed defect (frontend state/query issue)** — not a tRPC issue, not a
  server/router issue, not a database issue, not a seeded-data issue, not an
  authentication/context issue, not a serialization issue, not a runtime crash. The same defect
  pattern recurs in `src/components/reschedule-modal.tsx:30-37`.
- **Verification status: CONFIRMED FROM SOURCE + CONFIRMED MANUALLY** (the "stuck on Loading
  schedule..." symptom was directly observed per the task's baseline browser session; the root
  cause was established via source inspection plus live server-side probing that ruled out every
  backend layer)

---

## BOOKINGS

### Book a class
- Role: authenticated member (or any authenticated user, technically — no role check beyond
  "logged in"; a trainer/admin account could also book a class)
- Preconditions: class exists, not cancelled, not started yet; caller has an active,
  non-expired membership; sufficient credits (or unlimited sentinel `>= 999`); no existing
  booked/waitlisted row for the same class+user
- Business rule: if the class is at capacity, the booking is created as `waitlisted` with
  `creditsUsed: 0` — **credits are only deducted once a spot is actually confirmed**, not at
  waitlist-join time
- Source: `src/server/routers/bookings.ts:39-156`
- **Verification status: CONFIRMED FROM SOURCE + CONFIRMED MANUALLY (read path only)** — booking
  creation itself (a write) was not exercised live in this discovery session to avoid mutating
  seed data ahead of the refactor; the logic was traced statically.

### Cancel a booking
- Role: owner, or staff (admin/trainer) acting on any member's booking
- Business rule: refund only if `hoursUntil(startsAt) >= 12` (`FREE_CANCELLATION_HOURS`) **and**
  `creditsUsed > 0`; a cancelled booking whose status was `"booked"` (i.e. a confirmed spot)
  triggers promotion of the single oldest (`ORDER BY bookedAt ASC`) `"waitlisted"` booking for
  that class to `"booked"`, charging that member's membership the class's `creditCost`
- Edge case: refund/promotion math re-reads the membership row fresh at cancel-time rather than
  trusting any cached value, and clamps promoted-member deduction at `Math.max(0, ...)` to avoid
  negative credits
- Source: `src/server/routers/bookings.ts:158-255`
- **Verification status: CONFIRMED FROM SOURCE — NEEDS MANUAL VERIFICATION** for the exact 12-hour
  boundary and the waitlist-promotion path end-to-end (not exercised live)

### Mark attended (kiosk / front desk)
- Role: staff
- Business rule: only a `"booked"` status booking can be marked attended; inserts a `checkins`
  row with a `source` (`front_desk`/`kiosk`/`app`)
- **Behavior finding:** no server-side check of membership expiry or remaining credits at
  check-in time — the kiosk UI computes `isMembershipExpired`/`hasNoCredits` client-side and
  disables the button (`src/app/kiosk/page.tsx:50-54,168`), but a direct API call bypasses this
  entirely, since credits were already deducted at booking time and this procedure doesn't
  re-verify anything about the membership.
- Source: `src/server/routers/bookings.ts:257-293`
- **Verification status: CONFIRMED FROM SOURCE**

### Roster / upcoming-for-member / check-in count / waitlisted (mine)
- All staff- or self-scoped reads, straightforward joins. `waitlisted` computes each entry's
  queue position via a correlated `COUNT(... bookedAt < this.bookedAt)` per row (N+1-shaped: one
  extra query per waitlisted booking via `Promise.all`, not a single windowed query) — flagged as
  a minor performance note in `refactoring-candidates.md`, not a correctness issue.
- Source: `src/server/routers/bookings.ts:295-404`
- **Verification status: CONFIRMED FROM SOURCE**

---

## RESCHEDULING

### Reschedule
- Role: owner only (no staff override, unlike cancel)
- Preconditions: original booking active (`booked`/`waitlisted`), `hoursUntil(original.startsAt)
  >= 4` (`FREE_RESCHEDULE_HOURS`), target class **must have the exact same `name`** as the
  original (this is how the UI's "reschedule to another instance of the same class" constraint is
  enforced server-side, not just in the modal's client-side filter), target not the same class ID,
  target not started, target not cancelled, no existing active booking by this user for the
  target class
- Business rule: credits are **not** re-charged — the new booking's `creditsUsed` is copied
  verbatim from the original booking, even if the two class instances have different
  `creditCost` values in the schema (they don't in seed data, since `creditCost` is a
  per-class-name constant across the seed templates, but the code does not enforce or assume
  this — it is a latent inconsistency if an admin ever edits one instance's `creditCost`)
- The original booking is cancelled (`status: "cancelled"`) as part of the same logical operation,
  and a `reschedules` row is recorded linking both bookings/classes
- A read-only `validateReschedule` query exists with **exactly duplicated validation logic**
  against `reschedule`'s mutation — used by the frontend to pre-check without materializing intent
  (not currently called by `RescheduleModal`, which relies on the mutation's own error instead —
  so `validateReschedule` may be effectively dead code from the UI's perspective today)
- Source: `src/server/routers/reschedules.ts:41-381`
- **Verification status: CONFIRMED FROM SOURCE.** `validateReschedule` being unused by any
  frontend call site needs a repo-wide grep confirmation before removal is ever considered —
  **NEEDS MANUAL VERIFICATION** (not exhaustively grepped beyond the one component that owns this
  feature).

---

## WAITLIST

- Joining: implicit, via `bookings.book` when a class is full (see above)
- Leaving: `bookings.cancel` on a `"waitlisted"` booking — no refund logic applies (waitlisted
  bookings have `creditsUsed: 0` by construction, so the refund branch is a no-op for them)
- Promotion: FIFO by `bookedAt` ascending, one promotion per cancelled confirmed spot, no batch
  promotion if multiple spots free up in one operation (not currently possible anyway — only one
  booking is ever cancelled per call)
- Duplicate prevention: a user cannot hold two active (`booked`/`waitlisted`) rows for the same
  class simultaneously (`bookings.book`'s existing-row check)
- Notifications: the `notifications` table has a `"waitlist_promotion"` type and seed data
  includes one example row, but **no procedure in the codebase actually inserts a
  `waitlist_promotion` notification when a promotion happens** — `bookings.cancel`'s promotion
  branch (`src/server/routers/bookings.ts:212-252`) does not call into `notifications`. This is a
  real gap between the notification taxonomy and the code that would trigger it.
- Source: `src/server/routers/bookings.ts`, `src/db/schema.ts` (notifications enum)
- **Verification status: CONFIRMED FROM SOURCE** (the missing-notification gap was confirmed by
  grepping every write to the `notifications` table — only `notifications.broadcast` inserts,
  nothing in `bookings.ts`, `classes.ts`, or `corporate-bookings.ts` does)

---

## TRAINERS

### Upcoming classes / availability CRUD
- Role: trainer only, enforced by four separate manual `if (ctx.user.role !== "trainer")` checks
  inside `protectedProcedure`-tier procedures rather than a shared `trainerProcedure` — see
  `refactoring-candidates.md` #4
- `setAvailability` is an upsert keyed on `(trainerId, dayOfWeek)` — one row per day of week per
  trainer, at most 7 rows per trainer
- Source: `src/server/routers/trainers.ts:7-134`
- **Verification status: CONFIRMED FROM SOURCE**

### Check availability (overlap check)
- Role: trainer or admin — but **any** trainer can check **any** `trainerId`'s availability,
  including one that isn't themselves (no ownership restriction on the input parameter, unlike
  every other trainer procedure which implicitly scopes to `ctx.user.id`)
- Logic: converts `startsAt`/`durationMin` to UTC day-of-week + `HH:mm` strings, string-compares
  against the trainer's stored availability window for that day, then loops over **all** of that
  trainer's non-cancelled classes checking for interval overlap (`classStart < existEnd &&
  classEnd > existStart`) — an O(n) scan per call, not a single query
- Source: `src/server/routers/trainers.ts:136-210`
- **Verification status: CONFIRMED FROM SOURCE.** Not called from any page in the frontend today
  (no UI wires this up — `classes.create`/`update` on the admin side do not call
  `checkAvailability` before saving) — **NEEDS MANUAL VERIFICATION** that this is genuinely
  unused rather than missed during this read.

---

## KIOSK / FRONT DESK

- Role: staff only, enforced in the page component (`user?.role !== "admin" && ... !== "trainer"`
  → "Access denied") — **note this is a client-side-only gate for page access**; the underlying
  procedures it calls (`members.lookupByEmailOrPhone`, `bookings.upcomingForMember`,
  `bookings.markAttended`) are independently protected server-side via `staffProcedure`, so the
  page-level check is a UX convenience, not the actual security boundary — correctly backed by
  server-side enforcement.
- Flow: search by email/phone substring → select member → list bookings in the next N hours
  (`hoursAhead`, default 2) → check in
- Source: `src/app/kiosk/page.tsx`, `src/server/routers/members.ts:134-161`,
  `src/server/routers/bookings.ts:313-357`
- **Verification status: CONFIRMED FROM SOURCE — NEEDS MANUAL VERIFICATION** (not exercised live
  this session)

---

## PAYMENTS

- `mine`: self-scoped, joined through memberships → plans for a friendly plan name
- `all`: admin-only, paginated by `limit`
- `markPaid`: admin only; blocks `refunded → paid` transitions but allows `pending → paid` and
  (oddly) `paid → paid` (idempotent no-op, not explicitly blocked)
- `refund`: admin only; requires current status `"paid"`; on success also flips the linked
  membership's `status` to `"cancelled"` — **this happens regardless of how much time is left on
  the membership or whether classes have already been attended against it**; no credit clawback
  logic (a member could refund a payment after having already used most of the membership's
  credits, and simply loses access to the remaining ones — no partial refund calculation exists)
- Source: `src/server/routers/payments.ts`
- **Verification status: CONFIRMED FROM SOURCE**

---

## ADMIN

Nine independent read-only analytics procedures in one router (`admin.ts`), all `adminProcedure`:
`stats`, `classUtilisation`, `revenueByMonth`, `revenueByMethod`, `expiringMemberships`,
`refundCount`, `checkinsPerDay`, `topTrainers`, `noShowList`. Two behavior notes:

- `stats` and `classUtilisation` compute "how full is a class" with **different status filters**
  (`stats`'s `upcomingClasses` count doesn't touch bookings at all; `classUtilisation` uses
  `status in ('booked','attended')`) versus `classes.list`'s public "booked" count
  (`status = 'booked'` only) — three call sites, three subtly different definitions of the same
  underlying concept. Documented as existing behavior; see `refactoring-candidates.md` #7 for the
  refactor implication.

  **Update (implementation phase, P1-4): `classUtilisation`'s `booked`/`utilisation` values are
  confirmed to always be 0, for every class — a real, pre-existing bug, not a stylistic
  divergence.** Discovered while writing a characterization test
  (`src/server/routers/__tests__/classes.test.ts`) for this exact procedure. Root cause: the
  procedure's correlated subquery (`admin.ts`) compares `bookings.class_id` to `${classes.id}`,
  which Drizzle renders as a **bare, unqualified `"id"`** in the generated SQL — not
  `"classes"."id"` — because this query has no join, and Drizzle only fully-qualifies column
  references when a query involves more than one table. Since the subquery's own `FROM bookings`
  table also has a column literally named `id` (its primary key), SQL scoping resolves the
  unqualified `"id"` to `bookings.id`, not the intended `classes.id` — so the condition silently
  becomes `bookings.class_id = bookings.id`, which is essentially never true. Confirmed via
  `.toSQL()` inspection:
  `select "id", (select count(*) from "bookings" where "class_id" = "id" and "status" in
  ('booked','attended')) as "booked" from "classes" where "classes"."cancelled" = ? limit ?` —
  note the un-prefixed `"id"` inside the subquery. `classes.list`'s near-identical subquery does
  **not** have this bug, because that query also joins `users` (for `trainerName`), which causes
  Drizzle to fully-qualify every column reference throughout, including `"classes"."id"`.
  **Practical impact: the "Class utilisation" section of `/admin` has always shown 0% for every
  class.** This was not fixed as part of P1-4 — it is a correctness bug, not the capacity-counting
  *refactor* P1-4 was scoped to, and fixing it changes visible admin-dashboard output, which
  requires the same explicit go-ahead as any other behavior change. Flagged here and in
  `refactoring-candidates.md` #7 for a future, explicitly-authorized fix.
- `noShowList` does a second round-trip to fetch trainer names by ID rather than joining once —
  a minor, deliberate-looking N+1 avoidance (batches via `inArray`, not per-row), actually a
  reasonable pattern, called out only for completeness.
- Source: `src/server/routers/admin.ts`
- **Verification status: CONFIRMED FROM SOURCE + CONFIRMED MANUALLY** (admin dashboard queried
  directly and returned plausible aggregate data during HTTP probing this session, though full
  numeric correctness against the 791-row seed was not hand-verified — **NEEDS MANUAL
  VERIFICATION** for exact figures)

---

## CORPORATE

Structurally parallel to the member Bookings feature — see `current-architecture.md` §9.5 for the
side-by-side flow. Key differences from the member flow, all confirmed from source:

- Credit source is `companies.creditPoolBalance` (shared across all linked members), not a
  per-user `memberships.creditsRemaining`
- Free-cancellation window is **24 hours** (`CORPORATE_FREE_CANCELLATION_HOURS`), not 12
- `corporateBookings.markAttended` inserts a `checkins` row with `bookingId: null` (member-side
  check-ins always link a real `bookingId`; corporate check-ins never do) — an intentional-looking
  but undocumented asymmetry in the `checkins` table's use, worth flagging since any future
  reporting logic keyed on `checkins.bookingId` will silently exclude all corporate check-ins
- `adminCompanies` router: company CRUD, top-up, member link/unlink — all admin-only, all
  straightforward CRUD with existence checks
- Source: `src/server/routers/corporate-bookings.ts`, `src/server/routers/admin-companies.ts`
- **Verification status: CONFIRMED FROM SOURCE.** No corporate bookings exist in seed data
  (`corporate_bookings` table has 0 rows — confirmed in `baseline.md` §6), so **none of this
  domain's runtime behavior has been exercised live** — entirely **NEEDS MANUAL VERIFICATION**
  before or during refactor.

**Update (implementation phase, characterization testing):** confirmed live via
`src/server/routers/__tests__/corporate-bookings.test.ts` — the domain now has direct test
coverage, upgrading its status from "needs manual verification" to
**CONFIRMED BY TEST** for `book`/`cancel`/waitlist-promotion. Writing that coverage surfaced one
previously-undocumented finding:

- **Personal and corporate bookings do not share one capacity pool for the same class.**
  `bookings.book`'s fullness check counts `bookings` rows with `status = 'booked'`;
  `corporateBookings.book`'s fullness check
  (`src/server/routers/corporate-bookings.ts:131-141`) independently counts
  `corporateBookings` rows with `status = 'booked'` — the two counts are never combined. A class
  with `capacity = 1` can therefore end up with one confirmed personal booking **and** one
  confirmed corporate booking simultaneously, i.e. two people confirmed into a room built for
  one. Reproduced directly:
  `corporate-bookings.test.ts` → "does not count a personal (member) booking toward corporate
  capacity for the same class" — a personal booking fills the only seat, and a corporate booking
  for the same class still succeeds as `"booked"` rather than being waitlisted.
- This is now the **fourth** inconsistent definition of "how full is a class" in the codebase
  (see `refactoring-candidates.md` #7, which previously documented three). It is preserved as-is
  per the task's behavior-preservation mandate — it is not clear from the code whether this is a
  deliberate design (corporate seats reserved separately from public capacity) or an oversight,
  and closing it would be a genuine, product-visible capacity-semantics change, not a
  refactor-safe cleanup.

---

## NOTIFICATIONS

- `unreadCount`: polled every 30s by `NavBar`
- `list`: self-scoped, most recent first, capped at `limit` (default 50)
- `markAllAsRead`: self-scoped bulk update
- `broadcast`: admin-only, fans out one row per active... actually **per every `role='member'`
  user regardless of `active` status** — `notifications.broadcast`
  (`src/server/routers/notifications.ts:56-59`) selects `users WHERE role='member'` with no
  `active` filter, so deactivated member accounts still receive broadcast notifications
- As noted under Waitlist above, `waitlist_promotion` and `class_cancelled` notification types
  exist in the schema/seed data but **no code path currently creates them** — only `broadcast`
  (type `"announcement"`) is wired up to actually insert rows at runtime
- Source: `src/server/routers/notifications.ts`
- **Verification status: CONFIRMED FROM SOURCE**
