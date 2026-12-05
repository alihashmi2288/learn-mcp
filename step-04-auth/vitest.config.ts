import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "zod/v4": new URL("./node_modules/zod/index.js", import.meta.url).pathname.replace(
        /^\/([A-Za-z]:)/,
        "$1"
      ),
    },
  },
  test: {
    testTimeout: 20000,
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      isolatedStorage: false,
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-secret-for-vitest-at-least-32-characters-long",
          BETTER_AUTH_URL: "https://example.com",
        },
      },
    }),
  ],
});
