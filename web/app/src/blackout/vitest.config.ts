import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["app/src/blackout/**/*.test.ts"],
    environment: "node",
    setupFiles: ["test/setupHanTable.ts"],
  },
});
