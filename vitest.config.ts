import { defineConfig } from "vitest/config";
import path from "node:path";

// Mirrors the "@/*" -> "./src/*" path alias declared in tsconfig.json.
// Vitest (via Vite) does not read tsconfig "paths" on its own, so this
// must be declared explicitly for router tests to import "@/..." modules.
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
