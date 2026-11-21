import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@pocketdesk/core": here("./packages/core/src/index.ts"),
      "@/": here("./apps/web/"),
    },
  },
  test: {
    include: [
      "apps/*/src/**/*.test.ts",
      "packages/*/src/**/*.test.ts",
      "apps/web/lib/**/*.test.ts",
      "evals/**/*.test.ts",
    ],
    environment: "node",
    testTimeout: 20_000,
  },
});
