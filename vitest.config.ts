import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["cli/test/**/*.test.ts", "extension-*/test/**/*.test.ts", "lib/test/**/*.test.ts", "hackernews-archive-core/test/**/*.test.ts", "hackernews-archive-cli/test/**/*.test.ts", "chatgpt-archive-core/test/**/*.test.ts", "chatgpt-archive-cli/test/**/*.test.ts", "chatgpt-client-core/test/**/*.test.ts", "instagram-client-core/test/**/*.test.ts", "instagram-archive-core/test/**/*.test.ts", "instagram-archive-cli/test/**/*.test.ts", "letterboxd-client-core/test/**/*.test.ts", "letterboxd-archive-core/test/**/*.test.ts", "letterboxd-archive-cli/test/**/*.test.ts", "oedo-researcher/test/**/*.test.ts", "x-archive-core/test/**/*.test.ts", "x-archive-cli/test/**/*.test.ts", "x-discovery-core/test/**/*.test.ts", "x-discovery-cli/test/**/*.test.ts", "x-client-core/test/**/*.test.ts", "onefile-core/test/**/*.test.ts", "onefile-cli/test/**/*.test.ts", "research-core/test/**/*.test.ts", "research-cli/test/**/*.test.ts", "youtube-transcript-core/test/**/*.test.ts", "youtube-transcript-cli/test/**/*.test.ts", "scripts/**/*.test.ts"],
    exclude: ["**/*.browser.test.ts"],
    environment: "node",
    coverage: {
      include: [
        "cli/src/**/*.ts",
        "extension-*/src/**/*.{ts,mjs}",
        "lib/**/*.ts",
        "hackernews-archive-{core,cli}/src/**/*.ts",
        "chatgpt-archive-{core,cli}/src/**/*.ts",
        "chatgpt-client-core/src/**/*.ts",
        "instagram-client-core/src/**/*.ts",
        "instagram-archive-{core,cli}/src/**/*.ts",
        "letterboxd-client-core/src/**/*.ts",
        "letterboxd-archive-{core,cli}/src/**/*.ts",
        "oedo-researcher/src/**/*.ts",
        "onefile-{core,cli}/src/**/*.ts",
        "research-{core,cli,mcp}/src/**/*.ts",
        "x-archive-{core,cli}/src/**/*.ts",
        "x-discovery-{core,cli}/src/**/*.ts",
        "x-client-core/src/**/*.ts",
        "youtube-transcript-{core,cli}/src/**/*.ts",
        "scripts/**/*.{ts,mjs}",
      ],
      exclude: ["**/test/**", "**/*.test.ts", "**/*.d.ts"],
      reporter: ["text", "json-summary"],
      reportsDirectory: ".work/coverage",
    },
  },
});
