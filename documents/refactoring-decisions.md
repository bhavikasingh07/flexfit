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
