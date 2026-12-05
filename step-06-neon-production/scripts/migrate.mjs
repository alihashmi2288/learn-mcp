import fs from "node:fs";
import path from "node:path";
import pg from "pg";

function loadEnvVar(name) {
  if (process.env[name]) return process.env[name];
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const content = fs.readFileSync(devVarsPath, "utf8");
    const match = new RegExp(`^${name}=(.+)$`, "m").exec(content);
    if (match) return match[1].trim();
  }
  return null;
}

function getConnectorPassword() {
  const direct = loadEnvVar("APP_DB_PASSWORD");
  if (direct) return direct;
  const connectorUrl = loadEnvVar("CONNECTOR_DATABASE_URL") ?? loadEnvVar("DATABASE_URL");
  if (connectorUrl) {
    try {
      const parsed = new URL(connectorUrl);
      if (parsed.username === "stockroom_app" && parsed.password) {
        return decodeURIComponent(parsed.password);
      }
    } catch {
      // ignore invalid URL
    }
  }
  return null;
}

async function main() {
  const connectionString = loadEnvVar("OWNER_DATABASE_URL") ?? loadEnvVar("DATABASE_URL");
  if (!connectionString) {
    throw new Error("OWNER_DATABASE_URL or DATABASE_URL not found in environment or .dev.vars");
  }

  const client = new pg.Client({ connectionString });
  client.on("error", (err) => {
    console.error("Postgres client error:", err.message);
  });

  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const migrationsDir = path.resolve(process.cwd(), "db/migrations");
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const existing = await client.query(
        `SELECT 1 FROM schema_migrations WHERE filename = $1`,
        [file]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        console.log(`Skipping already applied migration: ${file}`);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      console.log(`Applying migration: ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(`INSERT INTO schema_migrations (filename) VALUES ($1)`, [file]);
        await client.query("COMMIT");
        console.log(`Applied: ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    const connectorPassword = getConnectorPassword();
    if (connectorPassword) {
      const escaped = connectorPassword.replace(/'/g, "''");
      await client.query(`ALTER ROLE stockroom_app WITH PASSWORD '${escaped}'`);
      console.log("Updated stockroom_app login password.");
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
