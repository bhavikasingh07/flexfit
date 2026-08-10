import { appRouter } from "@/server/routers/_app";
import type { Context } from "@/server/trpc";
import type { User } from "@/db/schema";
import type { TestDb } from "./test-db";

/**
 * Builds a tRPC server-side caller against a test database, bypassing
 * createContext()'s cookie-reading (which requires a real Next.js request).
 * ctx.user is supplied directly, exactly as the Context type expects.
 *
 * Note: authRouter.login/logout call next/headers's cookies() directly and
 * are not exercisable through this harness without mocking next/headers;
 * every other router is unaffected (see documents/testing-strategy.md).
 */
export function makeCaller(testDb: TestDb, user: User | null = null, token?: string) {
  const ctx: Context = { db: testDb.db, user, token };
  return appRouter.createCaller(ctx);
}
