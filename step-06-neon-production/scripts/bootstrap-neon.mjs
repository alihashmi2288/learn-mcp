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
  if (!baseUrlStr) throw new Error("DATABASE_URL missing in .dev.vars");

  const baseUrl = new URL(baseUrlStr);
  const client = new pg.Client({ connectionString: baseUrlStr });
  await client.connect();
  try {
    for (const dbName of ["learn_mcp_step06", "learn_mcp_step06_dev"]) {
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

  const devOwnerUrl = makeUrl("learn_mcp_step06_dev");
  const prodOwnerUrl = makeUrl("learn_mcp_step06");
  const devConnectorUrl = makeUrl("learn_mcp_step06_dev", "stockroom_app", appPassword);
  const prodConnectorUrl = makeUrl("learn_mcp_step06", "stockroom_app", appPassword);

  vars.set("BASE_NEON_URL", baseUrlStr);
  vars.set("APP_DB_PASSWORD", appPassword);
  vars.set("OWNER_DATABASE_URL", devOwnerUrl);
  vars.set("PROD_OWNER_DATABASE_URL", prodOwnerUrl);
  vars.set("DATABASE_URL", devConnectorUrl);
  vars.set("PROD_CONNECTOR_DATABASE_URL", prodConnectorUrl);
  vars.set("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE", devConnectorUrl);

  const out = Array.from(vars.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("\n") + "\n";
  fs.writeFileSync(devVarsPath, out, "utf8");
  console.log("Updated .dev.vars with dev/prod Neon URLs and Hyperdrive local connection string.");
}

main().catch((err) => {
  console.error("Bootstrap failed:", err.message);
  process.exit(1);
});
