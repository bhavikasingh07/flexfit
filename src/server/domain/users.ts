import type { User } from "@/db/schema";

export type PublicUser = Omit<User, "passwordHash">;

/**
 * Strips password-derived secrets before a user row is ever sent to a client.
 * Every procedure that returns a full `users` row must go through this.
 */
export function sanitizeUser(user: User): PublicUser {
  const { passwordHash: _passwordHash, ...safe } = user;
  return safe;
}
