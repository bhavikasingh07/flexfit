import { describe, it, expect } from "vitest";
import { users } from "@/db/schema";

describe("smoke: path alias resolution", () => {
  it("resolves @/db/schema", () => {
    expect(users).toBeDefined();
  });
});
