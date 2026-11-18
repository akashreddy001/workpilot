import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["src/**/*.test.ts"],
    // Database tests run separately: npm run test:integration
    exclude: ["src/**/*.integration.test.ts", "**/node_modules/**"],
    environment: "node",
  },
});
