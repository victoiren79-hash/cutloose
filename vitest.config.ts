import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "packages/*/test/**/*.test.ts",
      "apps/cli/src/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    exclude: [
      "node_modules/**",
      "examples/**",
      "apps/web/**",
      "dist/**",
      "**/.cutloose/**",
    ],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    pool: "forks",
  },
});
