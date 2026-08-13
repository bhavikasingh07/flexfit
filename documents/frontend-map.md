# Frontend Map — FlexFit Studio

Every route under `src/app` is a client component (`"use client"`); there are no server-rendered
data-fetching pages. `src/app/layout.tsx` is the only Server Component, and it only wraps
`Providers` + `NavBar` + `children`.

---

## `/` — `src/app/page.tsx` (38 lines)

- Purpose: static marketing/landing content
- Components: none beyond inline JSX
- Queries/mutations: none
- State: none
- Loading/error state: n/a
- Responsibilities: minimal, appropriately sized

---

## `/schedule` — `src/app/schedule/page.tsx` (83 lines)

- Purpose: public class listing + booking entry point
- Components: none (all inline)
- Queries: `trpc.auth.me.useQuery()`, `trpc.classes.list.useQuery({ from: new Date().toISOString() })`
- Mutations: `trpc.bookings.book.useMutation()`
- State: none local (fully query-driven)
- Loading state: `if (isLoading) return <p>Loading schedule...</p>` — **defective**, see
  `baseline.md` §8 and `behavior-inventory.md` (Schedule Page entry). The `isLoading` referenced
  here is `classes.list`'s, not `auth.me`'s.
- Error state: `book.error.message` rendered inline; no error UI for `classes.list` itself (if it
  ever genuinely errored — distinct from the infinite-loading defect — the page would silently
  fall through to `classes?.map(...)` with `classes` undefined, rendering "0 upcoming classes"
  with no explanation)
- Responsibility size: appropriately small; the defect is a one-line input-construction mistake,
  not a structural problem with the component

---

## `/plans` — `src/app/plans/page.tsx` (65 lines)

- Purpose: plan catalog + subscribe
- Queries: `auth.me`, `plans.list({})`
- Mutations: `plans.subscribe`
- State: none local
- Loading/error: standard `isLoading` guard; mutation error and success both rendered inline
- Responsibility size: appropriately small

---

## `/login` — `src/app/login/page.tsx` (78 lines)

- Purpose: sign in
- Queries: none
- Mutations: `auth.login`
- State: `email`, `password` (controlled inputs)
- Loading/error: `login.isPending` disables submit; `login.error.message` rendered
- Note: hardcodes the three demo credentials in the JSX (`admin@flexfit.test / admin123`, etc.) —
  fine for a hackathon/demo build, worth flagging if this ever ships beyond the demo
- Responsibility size: appropriately small

---

## `/dashboard` — `src/app/dashboard/page.tsx` (189 lines)

- Purpose: member's own membership summary, upcoming bookings, reschedule history
- Components: `RescheduleModal` (`src/components/reschedule-modal.tsx`)
- Queries: `members.profile`, `bookings.mine({ includePast: false })`, `reschedules.history`
- Mutations: `bookings.cancel`
- State: `rescheduleModal` (open/bookingId/className/classTime), `successMessage`
  (self-clearing via `setTimeout`)
- Loading/error: `isLoading` from `members.profile` gates the whole page; `cancel.error.message`
  rendered inline
- Responsibility size: reasonable for a dashboard, but it is the second-largest page and mixes
  three concerns (membership summary, bookings list + cancel/reschedule actions, reschedule
  history) in one file with no sub-components beyond the modal — a plausible (not urgent) split
  candidate if the page grows further.

---

## `/waitlist` — `src/app/waitlist/page.tsx` (65 lines)

- Purpose: member's own waitlisted bookings, with queue position, leave-waitlist action
- Queries: `bookings.waitlisted`
- Mutations: `bookings.cancel`
- State: none local
- Responsibility size: appropriately small

---

## `/notifications` — `src/app/notifications/page.tsx` (72 lines)

- Purpose: notification inbox
- Queries: `notifications.list`
- Mutations: `notifications.markAllAsRead`
- State: none local (derives `unreadCount` from the query result rather than a separate query —
  reasonable, avoids an extra request)
- Responsibility size: appropriately small

---

## `/trainer/schedule` — `src/app/trainer/schedule/page.tsx` (230 lines)

- Purpose: trainer's upcoming classes (with a per-class `ClassCard` showing roster/check-in
  counts) + weekly availability editor
- Components: `ClassCard` — a **locally-defined component inside the page file** (not extracted
  to `src/components/`), which independently queries `bookings.rosterFor` and
  `bookings.checkinCountFor` **per rendered class card** (i.e., N cards → 2N extra queries,
  batched by `httpBatchLink` into fewer HTTP calls but still N×2 distinct tRPC procedure calls)
- Queries: `auth.me`, `trainers.upcomingClasses`, `trainers.availability`, plus `ClassCard`'s two
  per-row queries
- Mutations: `trainers.setAvailability`, `trainers.removeAvailability`
- State: `editingDay`, `startTime`, `endTime` (inline day-editor form)
- Loading/error: combined `isLoading` flag from two top-level queries; no distinct error UI
- Responsibility size: the largest "single concern" page combined with a locally-scoped
  N-query sub-component — a reasonable split candidate (extract `ClassCard` to
  `src/components/`, or better, fold roster/check-in counts into `trainers.upcomingClasses`'s own
  server-side response to avoid the fan-out entirely — see `refactoring-candidates.md`).

---

## `/kiosk` — `src/app/kiosk/page.tsx` (182 lines)

- Purpose: front-desk member lookup + check-in
- Queries: `auth.me`, `members.lookupByEmailOrPhone` (debounced only by `length > 2`, not by time
  — every keystroke past 3 characters fires a new query, subject to normal query
  caching/de-duplication but not explicitly debounced), `bookings.upcomingForMember`,
  `members.byId`
- Mutations: `bookings.markAttended`
- State: `searchQuery`, `selectedMember` (typed `any` — see below), `checkinSuccess`
- Loading/error: per-query `isLoading`/`error` handled individually and reasonably
- **Weak typing:** `selectedMember` is declared `useState<any>(null)`. Given `lookupByEmailOrPhone`
  has a concrete tRPC-inferred return type, this `any` is an avoidable type-safety gap, not a
  necessity.
- Responsibility size: reasonable for what it does (search → select → list → check-in), single
  clear flow

---

## `/admin` — `src/app/admin/page.tsx` (85 lines)

- Purpose: top-level admin dashboard (stat tiles, class utilisation, recent payments)
- Queries: `admin.stats`, `admin.classUtilisation({ limit: 8 })`, `payments.all({ limit: 10 })`
- Mutations: none
- State: none local
- Responsibility size: appropriately small, purely presentational

---

## `/admin/attendance` — `src/app/admin/attendance/page.tsx` (116 lines)

- Purpose: 14-day check-in/no-show/top-trainer report
- Queries: `admin.checkinsPerDay`, `admin.topTrainers`, `admin.noShowList`
- Role gate: inline `user?.role !== "admin"` check (client-side only — backed correctly by
  `adminProcedure` server-side, so not an actual security gap, just a repeated pattern — see
  "Repeated role-gate pattern" below)
- Responsibility size: appropriately small, purely presentational

---

## `/admin/reports` — `src/app/admin/reports/page.tsx` (114 lines)

- Purpose: revenue-by-month, revenue-by-method, expiring-memberships, refund-count report
- Queries: `admin.revenueByMonth`, `admin.revenueByMethod`, `admin.expiringMemberships`,
  `admin.refundCount`
- No explicit role gate in this file (unlike `attendance`) — relies entirely on the server-side
  `adminProcedure` checks; a non-admin visiting this URL directly would see loading states
  followed by tRPC `FORBIDDEN` errors surfacing as unhandled query errors rather than a friendly
  "Access denied" message, an inconsistency with the other admin pages.
- Responsibility size: appropriately small, purely presentational

---

## `/admin/announcements` — `src/app/admin/announcements/page.tsx` (84 lines)

- Purpose: broadcast form
- Mutations: `notifications.broadcast`
- State: `title`, `message`, `success` (self-clearing)
- Responsibility size: appropriately small

---

## `/admin/companies` — `src/app/admin/companies/page.tsx` (168 lines)

- Purpose: company list + create-company form
- Queries: `adminCompanies.list`
- Mutations: `adminCompanies.create`
- State: `showForm`, `name`, `email`, `credits`, `error`, `success`
- Responsibility size: reasonable, one page doing one CRUD list+create flow

---

## `/admin/companies/[id]` — `src/app/admin/companies/[id]/page.tsx` (255 lines — largest page)

- Purpose: single company detail — credit pool top-up, linked-member management (search + link +
  unlink), recent corporate bookings
- Queries: `adminCompanies.getById`, `members.search` (gated on `memberQuery.length > 2`)
- Mutations: `adminCompanies.topUp`, `adminCompanies.updateActive`, `adminCompanies.linkMember`,
  `adminCompanies.unlinkMember`
- State: `topUpAmount`, `showTopUpForm`, `showMemberForm`, `memberQuery` — four toggled UI regions
  in one component
- **Weak typing:** `user: any`, `member: any`, `booking: any` used in three separate `.map()`
  callbacks instead of the tRPC-inferred row types
- Responsibility size: **the largest and most multi-concern page in the app** — four independent
  mutations, four pieces of toggle state, three rendered sub-sections (top-up, member management,
  booking history) in a single 255-line file with no sub-components. This is the single clearest
  frontend candidate for decomposition (e.g. `CreditPoolPanel`, `LinkedMembersPanel`,
  `RecentBookingsPanel`) — see `refactoring-candidates.md` #9.

---

## Shared components

### `NavBar` — `src/components/NavBar.tsx` (102 lines)

- Mounted globally via `layout.tsx`
- Queries: `auth.me`, `notifications.unreadCount` (polled every 30s, `enabled: !!user`)
- Mutations: `auth.logout`
- Role-conditional rendering: member/trainer/admin link sets computed inline
- This is the **only** place `unreadCount`'s 30-second poll lives — every page pays this cost
  while a user is signed in, which is reasonable for a notification badge but worth knowing before
  adding more global polling elsewhere.

### `RescheduleModal` — `src/components/reschedule-modal.tsx` (158 lines)

- Used only by `DashboardPage`
- Queries: `classes.list({ from: new Date().toISOString() }, { enabled: isOpen })` — **same
  unstable-query-key defect as `/schedule`**, gated by `enabled: isOpen` so it only manifests
  while the modal is open (see `baseline.md` §8)
- Mutations: `reschedules.reschedule`
- State: `selectedClassId`, `error`
- Responsibility size: appropriately scoped to its one job

---

## Repeated role-gate pattern (cross-cutting observation)

The exact idiom `if (user?.role !== "X") return <p className="muted">Access denied...</p>;`
(or the two-role variant) is copy-pasted, with minor wording differences, across
`kiosk/page.tsx`, `admin/attendance/page.tsx`, `trainer/schedule/page.tsx` — but **not** present
in `admin/reports/page.tsx`, `admin/companies/page.tsx`, `admin/companies/[id]/page.tsx`, or
`admin/announcements/page.tsx`, which rely purely on the server rejecting the query/mutation.
Both approaches are individually safe (the server-side `adminProcedure`/`staffProcedure` tier is
the actual enforcement in every case), but the inconsistency means a non-staff user gets a
noticeably different (and sometimes confusing) experience depending on which admin URL they
happen to visit directly. A single shared `<RequireRole role="admin">` wrapper would remove the
duplication and the inconsistency in one move — flagged in `refactoring-candidates.md`.

**Status: IMPLEMENTED (P1-6).** `src/components/RequireRole.tsx` now backs `kiosk/page.tsx`,
`admin/attendance/page.tsx`, and `trainer/schedule/page.tsx` — the three pages that had genuine
duplication. The 4 pages with no prior client-side gate were deliberately left as-is; adding one
would be new behavior, not deduplication, and needs a product decision about what they should
show. See `documents/refactoring-decisions.md` for the full reasoning.

## Components doing too much (summary)

1. ~~`src/app/admin/companies/[id]/page.tsx` — four mutations, four toggle states, three UI
   regions, `any`-typed row data.~~ **Resolved (P1-8):** split into `TopUpForm`, `AddMemberForm`,
   `LinkedMembersList`, `RecentBookingsList` (`src/components/companies/`), page reduced from 255
   to ~95 lines, no more `any`.
2. ~~`src/app/trainer/schedule/page.tsx` — locally-defined `ClassCard` sub-component.~~
   **Resolved (P1-8):** extracted to `src/components/ClassCard.tsx`. The underlying N+1-shaped
   per-row query fan-out (2 extra queries per rendered class) was deliberately left as-is — see
   `documents/refactoring-decisions.md` — folding those into `trainers.upcomingClasses`'s own
   response is a separate, larger change.
3. `src/app/dashboard/page.tsx` — three distinct concerns in one file (membership summary,
   bookings + actions, reschedule history), no sub-components beyond the modal. **Not addressed**
   — lower priority than the other two, not in the P1-8 scope for this pass.

No other page exceeds ~120 lines or mixes more than one clear concern.
