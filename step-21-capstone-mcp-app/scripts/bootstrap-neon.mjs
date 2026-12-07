import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

async function main() {
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (!fs.existsSync(devVarsPath)) {
    throw new Error(".dev.vars not found");
  }
  const raw = fs.readFileSync(devVarsPath, "utf8");
  const vars = new Map();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx > 0) {
      vars.set(trimmed.slice(0, idx), trimmed.slice(idx + 1));
    }
  }

  const baseUrlStr = vars.get("BASE_NEON_URL") ?? vars.get("OWNER_DATABASE_URL") ?? vars.get("DATABASE_URL");
  if (!baseUrlStr) throw new Error("BASE_NEON_URL or DATABASE_URL missing in .dev.vars");

  const baseUrl = new URL(baseUrlStr);
  const client = new pg.Client({ connectionString: baseUrlStr });
  await client.connect();
  try {
    const dbNames = [
      "learn_mcp_step21",
      "learn_mcp_step21_dev",
    ];
    for (const dbName of dbNames) {
      const res = await client.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [dbName]);
      if (res.rowCount === 0) {
        await client.query(`CREATE DATABASE ${dbName}`);
        console.log(`Created Neon database: ${dbName}`);
      } else {
        console.log(`Neon database already exists: ${dbName}`);
      }
    }
  } finally {
    await client.end();
  }

  const appPassword = vars.get("APP_DB_PASSWORD") ?? crypto.randomBytes(18).toString("hex");
  const makeUrl = (dbName, user, password) => {
    const u = new URL(baseUrl.toString());
    u.pathname = `/${dbName}`;
    if (user) u.username = user;
    if (password) u.password = password;
    return u.toString();
  };

  const devOwner = makeUrl("learn_mcp_step21_dev");
  const prodOwner = makeUrl("learn_mcp_step21");
  const devConnector = makeUrl("learn_mcp_step21_dev", "stockroom_app", appPassword);
  const prodConnector = makeUrl("learn_mcp_step21", "stockroom_app", appPassword);

  vars.set("BASE_NEON_URL", baseUrlStr);
  vars.set("APP_DB_PASSWORD", appPassword);
  vars.set("OWNER_DATABASE_URL", devOwner);
  vars.set("PROD_OWNER_DATABASE_URL", prodOwner);
  vars.set("DATABASE_URL", devConnector);
  vars.set("PROD_CONNECTOR_DATABASE_URL", prodConnector);
  vars.set("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE", devConnector);
  vars.set("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE", devConnector);

  const out = Array.from(vars.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("\n") + "\n";
  fs.writeFileSync(devVarsPath, out, "utf8");
  console.log("Updated .dev.vars with Step 21 Neon URLs.");
}

main().catch((err) => {
  console.error("Bootstrap failed:", err.message);
  process.exit(1);
});
