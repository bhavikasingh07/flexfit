import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, type TestDb } from "./test-db";
import { makeCaller } from "./test-caller";
import { makeUser } from "./fixtures";

// Regression test for P0-1: auth.me must never leak passwordHash.
// See documents/refactoring-decisions.md and documents/refactoring-candidates.md #2.
describe("auth.me", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("returns null when no user is signed in", async () => {
    const caller = makeCaller(testDb, null);
    const result = await caller.auth.me();
    expect(result).toBeNull();
  });

  it("does not include passwordHash for a signed-in user", async () => {
    const user = await makeUser(testDb, {
      email: "rahul@test.local",
      name: "Rahul",
      role: "member",
    });

    const caller = makeCaller(testDb, user, "fake-token");
    const result = await caller.auth.me();

    expect(result).not.toBeNull();
    expect(result).not.toHaveProperty("passwordHash");
  });

  it("still returns every legitimate field the frontend consumes", async () => {
    const user = await makeUser(testDb, {
      email: "meera@test.local",
      name: "Meera",
      phone: "+91 90000 00001",
      role: "trainer",
      active: true,
    });

    const caller = makeCaller(testDb, user, "fake-token");
    const result = await caller.auth.me();

    // NavBar and every page consuming auth.me only ever reads these fields
    // (verified by grep during discovery — see documents/refactoring-candidates.md #2).
    expect(result).toMatchObject({
      id: user.id,
      email: "meera@test.local",
      name: "Meera",
      phone: "+91 90000 00001",
      role: "trainer",
      active: true,
    });
  });
});
