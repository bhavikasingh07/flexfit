import * as schema from "@/db/schema";
import { hashPassword } from "@/lib/password";
import type { TestDb } from "./test-db";

let counter = 0;
function unique(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now()}-${counter}`;
}

export function isoDaysFromNow(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export function isoHoursFromNow(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

export function dateOnlyDaysFromNow(days: number): string {
  return isoDaysFromNow(days).slice(0, 10);
}

export async function makeUser(
  testDb: TestDb,
  overrides: Partial<typeof schema.users.$inferInsert> = {},
) {
  return testDb.db
    .insert(schema.users)
    .values({
      email: `${unique("user")}@test.local`,
      passwordHash: hashPassword("test-password"),
      name: "Test User",
      role: "member",
      active: true,
      ...overrides,
    })
    .returning()
    .get();
}

export async function makePlan(
  testDb: TestDb,
  overrides: Partial<typeof schema.membershipPlans.$inferInsert> = {},
) {
  return testDb.db
    .insert(schema.membershipPlans)
    .values({
      name: "Test Plan",
      priceCents: 100000,
      durationDays: 30,
      classCredits: 10,
      active: true,
      ...overrides,
    })
    .returning()
    .get();
}

export async function makeMembership(
  testDb: TestDb,
  userId: number,
  planId: number,
  overrides: Partial<typeof schema.memberships.$inferInsert> = {},
) {
  return testDb.db
    .insert(schema.memberships)
    .values({
      userId,
      planId,
      startDate: dateOnlyDaysFromNow(-1),
      endDate: dateOnlyDaysFromNow(30),
      creditsRemaining: 10,
      status: "active",
      ...overrides,
    })
    .returning()
    .get();
}

export async function makeClass(
  testDb: TestDb,
  overrides: Partial<typeof schema.classes.$inferInsert> = {},
) {
  return testDb.db
    .insert(schema.classes)
    .values({
      name: "Test Class",
      room: "Studio A",
      capacity: 10,
      startsAt: isoDaysFromNow(2),
      durationMin: 60,
      creditCost: 1,
      cancelled: false,
      ...overrides,
    })
    .returning()
    .get();
}

export async function makeBooking(
  testDb: TestDb,
  overrides: Partial<typeof schema.bookings.$inferInsert> &
    Pick<typeof schema.bookings.$inferInsert, "classId" | "userId">,
) {
  return testDb.db
    .insert(schema.bookings)
    .values({
      status: "booked",
      creditsUsed: 1,
      ...overrides,
    })
    .returning()
    .get();
}

export async function makeCompany(
  testDb: TestDb,
  overrides: Partial<typeof schema.companies.$inferInsert> = {},
) {
  return testDb.db
    .insert(schema.companies)
    .values({
      name: "Test Co",
      contactEmail: "hr@test.local",
      creditPoolBalance: 50,
      active: true,
      ...overrides,
    })
    .returning()
    .get();
}

export async function linkCompanyMember(testDb: TestDb, userId: number, companyId: number) {
  return testDb.db
    .insert(schema.companyMembers)
    .values({ userId, companyId })
    .returning()
    .get();
}
