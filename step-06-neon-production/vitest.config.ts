import fs from "node:fs";
import path from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const devVarsPath = path.resolve(import.meta.dirname, ".dev.vars");
if (
  !process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE &&
  fs.existsSync(devVarsPath)
) {
  const content = fs.readFileSync(devVarsPath, "utf8");
  const match = /^CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=(.+)$/m.exec(content);
  if (match) {
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = match[1].trim();
  }
}

export default defineConfig({
  test: {
    testTimeout: 40000,
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
});
