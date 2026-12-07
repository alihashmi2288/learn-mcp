import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function loadVars() {
  const vars = { ...process.env };
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const content = fs.readFileSync(devVarsPath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx > 0) {
        const key = trimmed.slice(0, idx);
        if (!vars[key]) vars[key] = trimmed.slice(idx + 1);
      }
    }
  }
  return vars;
}

const TARGET_KEYS = [
  { key: "OWNER_DATABASE_URL", label: "dev-shared" },
  { key: "ENTERPRISE_OWNER_DATABASE_URL", label: "dev-enterprise" },
  { key: "PROD_OWNER_DATABASE_URL", label: "prod-shared" },
  { key: "PROD_ENTERPRISE_OWNER_DATABASE_URL", label: "prod-enterprise" },
];

const vars = loadVars();
let ran = 0;

for (const { key, label } of TARGET_KEYS) {
  const url = vars[key];
  if (!url) {
    console.log(`Skipping ${label} (${key} not set)`);
    continue;
  }
  console.log(`\n=== Migrating tenant database: ${label} ===`);
  const res = spawnSync(process.execPath, ["scripts/migrate.mjs"], {
    stdio: "inherit",
    env: { ...vars, OWNER_DATABASE_URL: url },
  });
  if (res.status !== 0) {
    console.error(`Migration failed for ${label}`);
    process.exit(res.status ?? 1);
  }
  ran++;
}

if (ran === 0) {
  console.error("No tenant database URLs found to migrate.");
  process.exit(1);
}
console.log(`\nCompleted migrations across ${ran} tenant database(s).`);
