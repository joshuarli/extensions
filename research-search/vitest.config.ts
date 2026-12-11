import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["research-search/test/**/*.test.ts"], environment: "node" },
});
