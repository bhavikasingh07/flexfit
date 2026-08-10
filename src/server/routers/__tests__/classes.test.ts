import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, type TestDb } from "./test-db";
import { makeCaller } from "./test-caller";
import { makeUser, makeClass, makeBooking, isoDaysFromNow } from "./fixtures";

/**
 * Characterization + P1-4 regression tests for "how full is a class."
 * See documents/refactoring-candidates.md #7: there are multiple
 * intentionally different definitions of "booked count" in this codebase.
 * classes.list and bookings.book agree (status='booked' only, on the
 * `bookings` table) and now share computeCapacityStatus's arithmetic
 * (src/server/domain/booking-lifecycle.ts). admin.classUtilisation
 * deliberately counts 'attended' too, for reporting purposes — that
 * divergence is preserved, not merged, and pinned down explicitly below.
 */

async function fillClass(testDb: TestDb, classId: number, status: "booked" | "attended" | "cancelled" | "waitlisted", count: number) {
  for (let i = 0; i < count; i++) {
    const user = await makeUser(testDb);
    await makeBooking(testDb, { classId, userId: user.id, status, creditsUsed: status === "waitlisted" ? 0 : 1 });
  }
}

describe("classes.list capacity fields", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("reports spotsLeft and full=false for a partially booked class", async () => {
    const cls = await makeClass(testDb, { capacity: 5, startsAt: isoDaysFromNow(2) });
    await fillClass(testDb, cls.id, "booked", 3);

    const caller = makeCaller(testDb, null);
    const list = await caller.classes.list({ from: isoDaysFromNow(-1) });
    const found = list.find((c) => c.id === cls.id);

    expect(found?.booked).toBe(3);
    expect(found?.spotsLeft).toBe(2);
    expect(found?.full).toBe(false);
  });

  it("reports full=true and spotsLeft=0 once booked count reaches capacity", async () => {
    const cls = await makeClass(testDb, { capacity: 2, startsAt: isoDaysFromNow(2) });
    await fillClass(testDb, cls.id, "booked", 2);

    const caller = makeCaller(testDb, null);
    const list = await caller.classes.list({ from: isoDaysFromNow(-1) });
    const found = list.find((c) => c.id === cls.id);

    expect(found?.full).toBe(true);
    expect(found?.spotsLeft).toBe(0);
  });

  it("does not count waitlisted, cancelled, or attended bookings toward live capacity", async () => {
    const cls = await makeClass(testDb, { capacity: 10, startsAt: isoDaysFromNow(2) });
    await fillClass(testDb, cls.id, "booked", 2);
    await fillClass(testDb, cls.id, "waitlisted", 3);
    await fillClass(testDb, cls.id, "cancelled", 4);
    await fillClass(testDb, cls.id, "attended", 1);

    const caller = makeCaller(testDb, null);
    const list = await caller.classes.list({ from: isoDaysFromNow(-1) });
    const found = list.find((c) => c.id === cls.id);

    // Only the 2 'booked' rows count — matches bookings.book's own capacity
    // check exactly (both now share computeCapacityStatus).
    expect(found?.booked).toBe(2);
    expect(found?.spotsLeft).toBe(8);
  });
});

describe("admin.classUtilisation", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  // PRE-EXISTING BUG, discovered while writing this characterization test
  // (not introduced by this refactor — admin.ts was not modified in P1-4).
  //
  // admin.classUtilisation's booked count is always 0, for every class,
  // regardless of how many bookings exist. Root cause: the correlated
  // subquery's WHERE clause compares bookings.class_id to an *unqualified*
  // "id" column (src/server/routers/admin.ts's `${classes.id}` renders as
  // bare `"id"` in the generated SQL, not `"classes"."id"`, because this
  // query has no join — Drizzle only fully-qualifies column references when
  // a query joins multiple tables). Since the subquery's own FROM table
  // (`bookings`) also has an `id` column (its own primary key), SQL scoping
  // rules resolve the unqualified "id" to bookings.id, not classes.id — so
  // the condition is effectively `bookings.class_id = bookings.id`, which
  // is essentially never true. classes.list's near-identical subquery does
  // NOT have this bug, because that query joins `users` (for trainerName),
  // which makes Drizzle fully-qualify every column reference, including
  // `"classes"."id"` — confirmed by comparing both queries' .toSQL() output.
  //
  // This means the "Class utilisation" section of the admin dashboard
  // (src/app/admin/page.tsx) has always shown every class at 0% utilisation.
  // Documented in documents/behavior-inventory.md and
  // documents/refactoring-candidates.md #7. NOT fixed here — this is a
  // correctness bug, not part of the P1-4 refactor's authorized scope, and
  // fixing it changes visible admin-dashboard output, which requires the
  // same explicit go-ahead as any other behavior change.
  it("characterizes the current (buggy) behavior: booked/utilisation are always 0", async () => {
    const cls = await makeClass(testDb, { capacity: 4, startsAt: isoDaysFromNow(-1) });
    await fillClass(testDb, cls.id, "booked", 1);
    await fillClass(testDb, cls.id, "attended", 2);

    const admin = await makeUser(testDb, { role: "admin" });
    const caller = makeCaller(testDb, admin);

    const utilisation = await caller.admin.classUtilisation({ limit: 50 });
    const found = utilisation.find((c) => c.id === cls.id);

    expect(found?.booked).toBe(0);
    expect(found?.utilisation).toBe(0);

    // classes.list's independent (and correctly qualified) query on the
    // exact same underlying data returns the true booked-only count (1),
    // proving the divergence here is the bug above, not deliberate design.
    const publicList = await makeCaller(testDb, null).classes.list({
      from: isoDaysFromNow(-2),
      includeCancelled: true,
    });
    const publicFound = publicList.find((c) => c.id === cls.id);
    expect(publicFound?.booked).toBe(1);
  });
});
