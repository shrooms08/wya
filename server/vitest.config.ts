import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Each file runs in its own process: the server reads its settings from the environment at import.
    pool: "forks",
    testTimeout: 60_000,
  },
});
