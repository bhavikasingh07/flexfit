import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/db/schema";

/**
 * Router-level test harness.
 *
 * Copies the real, already-migrated flexfit.db (never mutated) to a throwaway
 * temp file so every test gets the exact production schema without hand-written
 * DDL that could drift from src/db/schema.ts. All seeded rows are then wiped so
 * each test brings its own small, deterministic fixtures instead of depending
 * on seed.ts's pseudo-random layout.
 */

const REAL_DB_PATH = path.resolve(process.cwd(), "flexfit.db");

export interface TestDb {
  db: ReturnType<typeof drizzle<typeof schema>>;
  client: Client;
  cleanup: () => void;
}

export async function createTestDb(): Promise<TestDb> {
  if (!fs.existsSync(REAL_DB_PATH)) {
    throw new Error(
      `flexfit.db not found at ${REAL_DB_PATH}. Run "pnpm db:push && pnpm db:seed" once before running tests.`,
    );
  }

  const tmpFile = path.join(
    os.tmpdir(),
    `flexfit-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`,
  );
  fs.copyFileSync(REAL_DB_PATH, tmpFile);

  const client = createClient({ url: `file:${tmpFile}` });
  const db = drizzle(client, { schema });

  // Wipe seed data in FK-safe order (mirrors src/db/seed.ts's own delete order)
  // so tests start from a clean slate and insert only what each test needs.
  await db.delete(schema.reschedules);
  await db.delete(schema.corporateBookings);
  await db.delete(schema.companyMembers);
  await db.delete(schema.companies);
  await db.delete(schema.notifications);
  await db.delete(schema.sessions);
  await db.delete(schema.checkins);
  await db.delete(schema.bookings);
  await db.delete(schema.payments);
  await db.delete(schema.memberships);
  await db.delete(schema.classes);
  await db.delete(schema.membershipPlans);
  await db.delete(schema.trainerAvailability);
  await db.delete(schema.users);

  return {
    db,
    client,
    cleanup: () => {
      client.close();
      // Best-effort: on Windows the native libsql handle can hold the file
      // lock for a moment after close(), which would otherwise turn a
      // passing test's teardown into a spurious EPERM failure. Leftover
      // files land in the OS temp dir and are harmless if a delete is missed.
      for (const suffix of ["", "-journal", "-wal", "-shm"]) {
        try {
          fs.rmSync(`${tmpFile}${suffix}`, { force: true });
        } catch {
          // ignore — see comment above
        }
      }
    },
  };
}
