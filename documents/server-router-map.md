# Server Router Map — FlexFit Studio

All 12 routers are registered in `src/server/routers/_app.ts`. Classification legend:
**transport-focused** (thin, mostly delegates), **business-logic-heavy** (non-trivial rules
computed inline), **data-access-heavy** (many queries, little logic), **mixed** (both, in the
same procedure body).

---

## `auth` — `src/server/routers/auth.ts`

- **Purpose:** session lifecycle (login/logout/register/whoami)
- **Procedures:**
  | Procedure | Tier | Input |
  |---|---|---|
  | `me` | public | none |
  | `login` | public | `{ email, password }` |
  | `register` | public | `{ email, password (min 6), name, phone? }` |
  | `logout` | protected | none |
- **Business logic:** password verification, session token issuance/expiry, active-account gate
- **DB access:** `users`, `sessions`
- **Frontend consumers:** `NavBar`, `LoginPage`, every page indirectly via `NavBar`
- **Dependencies:** `src/lib/password.ts`, `next/headers` cookies
- **Classification:** mixed (transport + business logic for session issuance)
- **Refactoring concerns:** `me` leaks `passwordHash` (see `refactoring-candidates.md` #2 —
  HIGH PRIORITY / SECURITY FINDING). `register` has no frontend entry point — dead from the UI's
  perspective today, confirm intent before touching.

---

## `members` — `src/server/routers/members.ts`

- **Purpose:** member profile, staff-facing member lookup/search, admin account management
- **Procedures:**
  | Procedure | Tier | Input |
  |---|---|---|
  | `profile` | protected | none |
  | `updateProfile` | protected | `{ name?, phone? }` |
  | `search` | staff | `{ q, limit }` |
  | `byId` | staff | `{ id }` |
  | `setActive` | admin | `{ id, active }` |
  | `setRole` | admin | `{ id, role }` |
  | `lookupByEmailOrPhone` | staff | `{ query }` |
- **Business logic:** minimal — mostly field selection/shaping (correctly excludes `passwordHash`
  in `byId`)
- **DB access:** `users`, `memberships`, `membershipPlans`, `bookings`
- **Frontend consumers:** `DashboardPage` (`profile`), `KioskPage` (`lookupByEmailOrPhone`,
  `byId`), `CompanyDetailsPage` (`search`)
- **Classification:** data-access-heavy, low logic
- **Refactoring concerns:** `setActive`/`setRole` have no self-protection against an admin
  locking themselves out (see `behavior-inventory.md`).

---

## `plans` — `src/server/routers/plans.ts`

- **Purpose:** membership plan catalog + self-service subscription
- **Procedures:**
  | Procedure | Tier | Input |
  |---|---|---|
  | `list` | public | `{ includeInactive }` |
  | `subscribe` | protected | `{ planId, method }` |
  | `create` | admin | `{ name, description?, priceCents, durationDays, classCredits }` |
  | `setActive` | admin | `{ id, active }` |
- **Business logic:** membership window computation (`addDays` helper, local to this file),
  immediate `payments` row creation as `"paid"`
- **DB access:** `membershipPlans`, `memberships`, `payments`
- **Frontend consumers:** `PlansPage`
- **Classification:** mixed
- **Refactoring concerns:** no guard against stacking multiple concurrent active memberships
  (documented behavior, see `behavior-inventory.md`, not a bug to silently fix).

---

## `classes` — `src/server/routers/classes.ts`

- **Purpose:** class schedule CRUD + public listing with live capacity
- **Procedures:**
  | Procedure | Tier | Input |
  |---|---|---|
  | `list` | public | `{ from?, to?, includeCancelled }` |
  | `byId` | public | `{ id }` |
  | `create` | staff | `{ name, description?, trainerId?, room, capacity, startsAt, durationMin, creditCost }` |
  | `update` | staff | `{ id, name?, room?, capacity?, startsAt?, trainerId? }` |
  | `cancel` | admin | `{ id }` |
- **Business logic:** capacity math (`spotsLeft`, `full`) via correlated subquery; cancellation
  cascade to bookings (status flip, **no refund, no notification** — see
  `behavior-inventory.md`)
- **DB access:** `classes`, `users` (trainer join), `bookings`
- **Frontend consumers:** `SchedulePage`, `RescheduleModal`, `TrainerSchedulePage` (indirectly via
  `trainers.upcomingClasses`, which queries `classes` directly rather than calling this router)
- **Classification:** mixed
- **Refactoring concerns:** `byId` is `publicProcedure` and returns full member roster
  (name+email) to unauthenticated callers — see `behavior-inventory.md`. `staffProcedure` on
  `create`/`update` lets any trainer edit any class, not just their own — needs product
  clarification, not an assumed bug. `update`'s Zod schema hand-duplicates `create`'s fields as
  `.optional()` rather than deriving via `.partial()`.

---

## `bookings` — `src/server/routers/bookings.ts` (404 lines — largest router)

- **Purpose:** the core member booking lifecycle: book, cancel (+ waitlist promotion), check-in,
  staff rosters
- **Procedures:**
  | Procedure | Tier | Input |
  |---|---|---|
  | `mine` | protected | `{ includePast }` |
  | `book` | protected | `{ classId }` |
  | `cancel` | protected | `{ bookingId }` |
  | `markAttended` | staff | `{ bookingId, source }` |
  | `rosterFor` | staff | `{ classId }` |
  | `upcomingForMember` | staff | `{ userId, hoursAhead }` |
  | `checkinCountFor` | staff | `{ classId }` |
  | `waitlisted` | protected | none |
- **Business logic:** the entire credit/capacity/waitlist/refund state machine lives here —
  `FREE_CANCELLATION_HOURS = 12`, `UNLIMITED_CREDITS = 999`, local `hoursUntil()` and
  `activeMembershipFor()` helpers (both duplicated verbatim in other routers — see
  `refactoring-candidates.md` #1)
- **DB access:** `bookings`, `classes`, `memberships`, `checkins`, `users`
- **Frontend consumers:** `SchedulePage`, `DashboardPage`, `WaitlistPage`, `KioskPage`,
  `TrainerSchedulePage` (via the `ClassCard` sub-component's `rosterFor`/`checkinCountFor` calls)
- **Classification:** business-logic-heavy, the single most important file to understand before
  any refactor of the booking domain
- **Refactoring concerns:** `waitlisted`'s per-row position calculation is N+1-shaped
  (`Promise.all` over a `.map`, one query per row); `markAttended` has no server-side eligibility
  re-check (see `behavior-inventory.md`); this file and `corporate-bookings.ts` are ~70%
  structurally identical — the clearest single extraction target in the codebase.

---

## `reschedules` — `src/server/routers/reschedules.ts`

- **Purpose:** self-service move of an existing booking to another instance of the same class
- **Procedures:**
  | Procedure | Tier | Input |
  |---|---|---|
  | `reschedule` | protected | `{ fromBookingId, toClassId }` |
  | `history` | protected | none |
  | `validateReschedule` | protected | `{ fromBookingId, toClassId }` (read-only mirror of `reschedule`'s checks) |
- **Business logic:** `FREE_RESCHEDULE_HOURS = 4`, same-class-name constraint, credits carried
  over without recharge; duplicates `hoursUntil()`/`activeMembershipFor()` from `bookings.ts`
- **DB access:** `reschedules`, `bookings`, `classes`, `memberships`
- **Frontend consumers:** `RescheduleModal`, `DashboardPage` (history section)
- **Classification:** business-logic-heavy
- **Refactoring concerns:** `validateReschedule` duplicates ~90% of `reschedule`'s validation
  logic in a second, parallel implementation that must be kept in sync by hand — genuine
  duplication, not just a style nit. Appears unused by the current `RescheduleModal` (needs
  confirmation before removal).

---

## `corporateBookings` — `src/server/routers/corporate-bookings.ts`

- **Purpose:** the same booking lifecycle as `bookings.ts`, but drawing from a company's shared
  credit pool instead of an individual membership
- **Procedures:** `mine`, `book`, `cancel`, `markAttended`, `rosterFor` — same shapes as
  `bookings.ts`'s equivalents
- **Business logic:** `CORPORATE_FREE_CANCELLATION_HOURS = 24`; company pool debit/credit instead
  of membership credits; third independent copy of `hoursUntil()`
- **DB access:** `corporateBookings`, `classes`, `companies`, `companyMembers`, `checkins`, `users`
- **Frontend consumers:** none found in the current page set — no `/corporate` member-facing
  booking page exists yet (only the admin-facing `adminCompanies` pages exist). This router
  currently has **no confirmed frontend consumer**, worth flagging for product clarification.
- **Classification:** business-logic-heavy, near-duplicate of `bookings.ts`
- **Refactoring concerns:** the primary target for shared-domain extraction (see
  `refactoring-candidates.md` #1). `markAttended` inserts `checkins.bookingId: null` — an
  asymmetry with member check-ins worth preserving deliberately or fixing deliberately, not by
  accident.

---

## `payments` — `src/server/routers/payments.ts`

- **Purpose:** payment history + admin payment-state transitions
- **Procedures:**
  | Procedure | Tier | Input |
  |---|---|---|
  | `mine` | protected | none |
  | `all` | admin | `{ limit }` |
  | `markPaid` | admin | `{ id }` |
  | `refund` | admin | `{ id }` |
- **Business logic:** status transition guards (`refunded` can't → `paid`; `paid` required to
  → `refunded`); `refund` cascades to cancel the linked membership with no credit clawback
- **DB access:** `payments`, `users`, `memberships`, `membershipPlans`
- **Frontend consumers:** `AdminPage` (`all`), `PlansPage` invalidates `mine` after subscribing
  but nothing currently renders `payments.mine` in the UI — no member-facing payment history page
  exists
- **Classification:** mixed, small
- **Refactoring concerns:** no partial-refund/credit-clawback logic — documented existing
  behavior. `payments.mine` has no frontend consumer today.

---

## `admin` — `src/server/routers/admin.ts` (269 lines, 9 unrelated read queries)

- **Purpose:** operational/reporting dashboard aggregates
- **Procedures:** `stats`, `classUtilisation`, `revenueByMonth`, `revenueByMethod`,
  `expiringMemberships`, `refundCount`, `checkinsPerDay`, `topTrainers`, `noShowList` — all
  `adminProcedure`, all read-only
- **Business logic:** aggregate SQL (mostly raw `sql\`...\`` templates for counts/sums/group-by)
  written per-procedure rather than shared
- **DB access:** touches nearly every table in the schema
- **Frontend consumers:** `AdminPage`, `AdminAttendancePage`, `AdminReportsPage`
- **Classification:** data-access-heavy (this router is essentially a reporting facade — no
  writes at all)
- **Refactoring concerns:** the clearest "God router" — 9 independently-evolving reporting queries
  in one file with no shared grouping/date-range helpers; `stats`'s and `classUtilisation`'s
  differing "how full" status filters (see `refactoring-candidates.md` #7) are both in this file.

---

## `adminCompanies` — `src/server/routers/admin-companies.ts`

- **Purpose:** corporate account management (companies + their linked members)
- **Procedures:** `list`, `getById`, `create`, `updateActive`, `topUp`, `linkMember`,
  `unlinkMember` — all `adminProcedure`
- **Business logic:** straightforward CRUD, existence checks, `linkMember` enforces
  `role === "member"` and prevents duplicate links
- **DB access:** `companies`, `companyMembers`, `users`, `corporateBookings`, `classes`
- **Frontend consumers:** `CompaniesPage`, `CompanyDetailsPage`
- **Classification:** data-access-heavy, low logic, cleanest router in the codebase (consistent
  patterns, no manual auth re-checks, no duplicated helpers)
- **Refactoring concerns:** none significant — a good reference example for what the other
  routers should structurally resemble after refactor.

---

## `notifications` — `src/server/routers/notifications.ts`

- **Purpose:** in-app notification inbox + admin broadcast
- **Procedures:** `unreadCount`, `list`, `markAllAsRead` (all self-scoped, protected),
  `broadcast` (admin)
- **Business logic:** `broadcast` fans out one row per `role='member'` user (no `active` filter —
  see `behavior-inventory.md`)
- **DB access:** `notifications`, `users`
- **Frontend consumers:** `NavBar` (`unreadCount`, polled), `NotificationsPage`,
  `AnnouncementsPage` (`broadcast`)
- **Classification:** transport-focused, thin
- **Refactoring concerns:** this is the **only** writer to the `notifications` table anywhere in
  the codebase — `waitlist_promotion` and `class_cancelled` notification types exist in the schema
  but nothing ever inserts them (see `behavior-inventory.md`). If that's intentional
  future-scaffolding, fine; if it's a gap, it needs a product decision before code changes.

---

## `trainers` — `src/server/routers/trainers.ts`

- **Purpose:** trainer self-service availability + schedule-conflict checking
- **Procedures:** `upcomingClasses`, `availability`, `setAvailability`, `removeAvailability` (all
  `protectedProcedure` + manual role check), `checkAvailability` (`protectedProcedure` + manual
  admin-or-trainer check)
- **Business logic:** day-of-week + `HH:mm` string-range overlap checking (`checkAvailability`)
- **DB access:** `classes`, `users`, `trainerAvailability`
- **Frontend consumers:** `TrainerSchedulePage`
- **Classification:** mixed
- **Refactoring concerns:** the clearest candidate for a `trainerProcedure` middleware — the same
  `if (ctx.user.role !== "trainer") throw ...` block is repeated in four procedure bodies rather
  than pulled into a tier alongside `staffProcedure`/`adminProcedure` (`src/server/trpc.ts`).
  `checkAvailability` doesn't restrict a trainer caller to their own `trainerId` — the only
  ownership gap in an otherwise self-scoped router. `checkAvailability` has no frontend consumer
  today (needs confirmation).

---

## Cross-router summary table

| Router | Classification | Lines | Frontend consumers | Biggest concern |
|---|---|---|---|---|
| `auth` | mixed | 112 | all pages (via NavBar) | `me` leaks `passwordHash` |
| `members` | data-access | 163 | dashboard, kiosk, companies | admin self-lockout gap |
| `plans` | mixed | 101 | plans page | membership stacking |
| `classes` | mixed | 156 | schedule, reschedule modal | public roster leak on `byId` |
| `bookings` | business-logic | 404 | schedule, dashboard, waitlist, kiosk, trainer | duplication with `corporateBookings` |
| `reschedules` | business-logic | 381 | reschedule modal, dashboard | `validateReschedule` duplication |
| `corporateBookings` | business-logic | 325 | **none found** | duplication with `bookings`; unused? |
| `payments` | mixed | 108 | admin page | no member-facing consumer for `mine` |
| `admin` | data-access | 269 | admin, attendance, reports pages | "God router," inconsistent capacity math |
| `adminCompanies` | data-access | 225 | companies pages | none — cleanest router |
| `notifications` | transport | 76 | navbar, notifications, announcements | schema/code taxonomy gap |
| `trainers` | mixed | 211 | trainer schedule page | repeated manual auth checks |
