import fs from "node:fs";
import path from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const devVarsPath = path.resolve(import.meta.dirname, ".dev.vars");
if (fs.existsSync(devVarsPath)) {
  const content = fs.readFileSync(devVarsPath, "utf8");
  for (const key of [
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE",
  ]) {
    if (!process.env[key]) {
      const match = new RegExp(`^${key}=(.+)$`, "m").exec(content);
      if (match) {
        process.env[key] = match[1].trim();
      }
    }
  }
}

export default defineConfig({
  test: {
    testTimeout: 40000,
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      remoteBindings: false,
      miniflare: {
        bindings: {
          USE_TEST_EMBEDDER: "true",
        },
      },
    }),
  ],
});
