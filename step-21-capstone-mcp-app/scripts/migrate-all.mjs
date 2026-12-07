import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

function loadDevVars() {
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  const raw = fs.readFileSync(devVarsPath, "utf8");
  const vars = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx > 0) {
      vars[trimmed.slice(0, idx)] = trimmed.slice(idx + 1);
    }
  }
  return vars;
}

function main() {
  const vars = loadDevVars();
  const appPassword = vars.APP_DB_PASSWORD;
  const targets = [
    { name: "dev", ownerUrl: vars.OWNER_DATABASE_URL },
    { name: "prod", ownerUrl: vars.PROD_OWNER_DATABASE_URL },
  ];

  for (const target of targets) {
    if (!target.ownerUrl) {
      throw new Error(`Missing owner database URL for target "${target.name}" in .dev.vars`);
    }
    console.log(`\n=== Migrating inventory database: ${target.name} ===`);
    execFileSync(process.execPath, [path.resolve(process.cwd(), "scripts/migrate.mjs")], {
      stdio: "inherit",
      env: {
        ...process.env,
        OWNER_DATABASE_URL: target.ownerUrl,
        APP_DB_PASSWORD: appPassword ?? "",
      },
    });
  }
  console.log("\nCompleted migrations across 2 Stockroom Inventory database(s).");
}

main();
