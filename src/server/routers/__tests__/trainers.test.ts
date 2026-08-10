import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, type TestDb } from "./test-db";
import { makeCaller } from "./test-caller";
import { makeUser } from "./fixtures";

/**
 * Authorization tests for the P1-3 trainerProcedure introduction
 * (src/server/trpc.ts, src/server/routers/trainers.ts). Pins down that
 * trainerProcedure is trainer-only (does NOT include admin) for the four
 * self-scoped procedures, while checkAvailability keeps its existing
 * staff-wide (admin or trainer) access — see documents/refactoring-decisions.md.
 */
describe("trainers router authorization", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(() => {
    testDb.cleanup();
  });

  it("allows a trainer to call upcomingClasses/availability", async () => {
    const trainer = await makeUser(testDb, { role: "trainer" });
    const caller = makeCaller(testDb, trainer);

    await expect(caller.trainers.upcomingClasses()).resolves.toEqual([]);
    await expect(caller.trainers.availability()).resolves.toEqual([]);
  });

  it("rejects a member from upcomingClasses/availability/setAvailability/removeAvailability", async () => {
    const member = await makeUser(testDb, { role: "member" });
    const caller = makeCaller(testDb, member);

    await expect(caller.trainers.upcomingClasses()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.trainers.availability()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.trainers.setAvailability({ dayOfWeek: 1, startTime: "09:00", endTime: "17:00" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.trainers.removeAvailability({ dayOfWeek: 1 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects an admin from the trainer self-scoped procedures (unchanged from before this refactor)", async () => {
    const admin = await makeUser(testDb, { role: "admin" });
    const caller = makeCaller(testDb, admin);

    // trainerProcedure is deliberately narrower than staffProcedure: an
    // admin has never been able to call these, since they operate
    // implicitly on ctx.user.id with no target-trainer parameter.
    await expect(caller.trainers.upcomingClasses()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.trainers.availability()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("allows both a trainer and an admin to call checkAvailability", async () => {
    const trainer = await makeUser(testDb, { role: "trainer" });
    const admin = await makeUser(testDb, { role: "admin" });

    const trainerCaller = makeCaller(testDb, trainer);
    const adminCaller = makeCaller(testDb, admin);

    const input = { trainerId: trainer.id, startsAt: new Date().toISOString(), durationMin: 60 };

    await expect(trainerCaller.trainers.checkAvailability(input)).resolves.toBeDefined();
    await expect(adminCaller.trainers.checkAvailability(input)).resolves.toBeDefined();
  });

  it("rejects a member from checkAvailability", async () => {
    const member = await makeUser(testDb, { role: "member" });
    const caller = makeCaller(testDb, member);

    await expect(
      caller.trainers.checkAvailability({
        trainerId: 1,
        startsAt: new Date().toISOString(),
        durationMin: 60,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
