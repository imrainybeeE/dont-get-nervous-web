import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { reactAliases } from "./app/reactAliases.ts";

export default defineConfig({
  resolve: { alias: reactAliases },
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["test/**/*.test.ts", "app/test/**/*.test.ts", "app/test/**/*.test.tsx"],
          exclude: ["test/Browser/**"],
          environment: "node",
          setupFiles: ["test/setupHanTable.ts"],
        },
      },
      {
        // The same backend in real engines: Chromium, and WebKit for iPad Safari.
        test: {
          name: "browser",
          include: ["test/Browser/**/*.test.ts"],
          setupFiles: ["test/setupHanTable.ts"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }, { browser: "webkit" }],
          },
        },
      },
    ],
  },
});
