import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const EMBEDDING_DIMS = 1024;
const SYNONYM_GROUPS = {
  discount: ["discount", "markdown", "rebate", "off", "price", "reduction", "percent", "promo"],
  return: ["return", "returns", "refund", "refunds", "exchange", "opened", "damaged", "unopened", "restock"],
  credit: ["credit", "net", "invoice", "payment", "terms", "overdue", "limit", "days", "billing"],
  cold: ["cold", "chill", "refrigerated", "vaccine", "vaccines", "insulated", "thermal", "cooler", "ice", "storage"],
  grain: ["rice", "basmati", "flour", "wheat", "grain", "grains", "sack", "baking", "pantry"],
  oil: ["oil", "cooking", "frying", "canola", "sunflower", "kitchen"],
  tea: ["tea", "green", "beverage", "drink", "leaf", "brew"],
  sugar: ["sugar", "sweetener", "cane", "granulated", "bakery"],
};
const TOKEN_TO_CANONICAL = new Map();
for (const [canon, words] of Object.entries(SYNONYM_GROUPS)) {
  for (const w of words) TOKEN_TO_CANONICAL.set(w, canon);
}

function fnv1a(str, seed = 2166136261) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

export function deterministicEmbed(texts) {
  return texts.map((text) => {
    const vec = new Float64Array(EMBEDDING_DIMS);
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    for (const tok of tokens) {
      const canonical = TOKEN_TO_CANONICAL.get(tok) ?? tok;
      vec[fnv1a(`w:${canonical}`) % EMBEDDING_DIMS] += 2.0;
      vec[fnv1a(`w2:${canonical}`, 0x9e3779b9) % EMBEDDING_DIMS] += 1.5;
      for (let i = 0; i <= tok.length - 3; i++) {
        vec[fnv1a(`t:${tok.slice(i, i + 3)}`) % EMBEDDING_DIMS] += 0.4;
      }
    }
    let normSq = 0;
    for (let i = 0; i < EMBEDDING_DIMS; i++) normSq += vec[i] * vec[i];
    const norm = Math.sqrt(normSq) || 1;
    return Array.from(vec, (v) => Number((v / norm).toFixed(6)));
  });
}

export function loadEnv() {
  const vars = { ...process.env };
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    for (const line of fs.readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx > 0 && !vars[trimmed.slice(0, idx)]) {
        vars[trimmed.slice(0, idx)] = trimmed.slice(idx + 1);
      }
    }
  }
  return vars;
}

export async function embedWithEnv(vars, texts) {
  if (vars.USE_TEST_EMBEDDER !== "true" && vars.WORKERS_AI_API_TOKEN && vars.CLOUDFLARE_ACCOUNT_ID) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${vars.CLOUDFLARE_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${vars.WORKERS_AI_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: texts }),
      }
    );
    const json = await res.json();
    if (!res.ok || !json?.result?.data) {
      throw new Error(`Workers AI embed failed (${res.status}): ${JSON.stringify(json)}`);
    }
    return json.result.data;
  }
  return deterministicEmbed(texts);
}

const PRODUCT_DESCRIPTIONS = {
  "prod-1": "Refined cooking oil 5 liter jerrycan for commercial kitchens, frying, and pantry staples.",
  "prod-2": "Aged basmati rice 10kg sack for wholesale grocers, restaurants, and grain distributors.",
  "prod-3": "Stone-milled wheat flour 20kg bag for bakeries, rotis, and staple food distributors.",
  "prod-4": "Loose-leaf green tea 500g pack for cafes, tea stalls, and beverage retailers.",
  "prod-5": "Refined white cane sugar 50kg sack for confectioners, bakeries, and bulk buyers.",
};

const POLICY_SETS = {
  "org-shared": [
    {
      documentId: "discounts.md",
      title: "Distributor Discount Policy",
      lines: [
        "Standard distributors may offer up to a 15% volume discount on orders above 50,000 PKR.",
        "New retail accounts qualify for a 10% introductory markdown on their first invoice only.",
        "Discounts above 15% require written approval from the regional sales manager.",
      ],
    },
    {
      documentId: "returns.md",
      title: "Returns and Refunds Policy",
      lines: [
        "Unopened dry goods may be returned within 14 days of delivery for a full refund.",
        "Opened food items or broken seals are non-refundable unless damaged in transit.",
        "Damaged shipments must be reported with photos within 48 hours of receipt for replacement.",
      ],
    },
    {
      documentId: "credit.md",
      title: "Credit and Payment Terms",
      lines: [
        "Approved accounts receive Net-30 payment terms up to a 250,000 PKR credit limit.",
        "Overdue invoices past 45 days trigger an automatic hold on new orders.",
      ],
    },
  ],
  "org-enterprise": [
    {
      documentId: "discounts.md",
      title: "Enterprise Discount Policy",
      lines: [
        "Enterprise accounts are capped at a maximum 5% discount without VP finance sign-off.",
        "New branch openings receive a 3% introductory rebate on their first bulk order.",
      ],
    },
    {
      documentId: "returns.md",
      title: "Enterprise Returns Policy",
      lines: [
        "Unopened pallets may be returned within 30 days with a 5% restocking fee.",
        "Opened or temperature-abused items cannot be returned or refunded.",
      ],
    },
    {
      documentId: "credit.md",
      title: "Enterprise Credit Terms",
      lines: [
        "Enterprise retail partners receive Net-60 invoice billing up to 2,000,000 PKR.",
      ],
    },
  ],
};

async function seedAndEmbedDb(vars, connectionString, orgId, docs) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    // Ensure product descriptions & embeddings
    const prodEntries = Object.entries(PRODUCT_DESCRIPTIONS);
    const prodVecs = await embedWithEnv(vars, prodEntries.map(([, d]) => d));
    for (let i = 0; i < prodEntries.length; i++) {
      const [productId, desc] = prodEntries[i];
      await client.query(
        `UPDATE products SET description = $3, description_embedding = $4::vector WHERE org_id = $1 AND product_id = $2`,
        [orgId, productId, desc, `[${prodVecs[i].join(",")}]`]
      );
    }

    for (const doc of docs) {
      await client.query(
        `INSERT INTO policy_documents (org_id, document_id, title, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = NOW()`,
        [orgId, doc.documentId, doc.title]
      );
      await client.query(
        `DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`,
        [orgId, doc.documentId]
      );
      const vecs = await embedWithEnv(vars, doc.lines);
      for (let i = 0; i < doc.lines.length; i++) {
        await client.query(
          `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [orgId, doc.documentId, i + 1, doc.lines[i], `[${vecs[i].join(",")}]`]
        );
      }
    }
    await client.query("COMMIT");
    console.log(`Embedded ${docs.length} policy documents + ${prodEntries.length} product descriptions for ${orgId}`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

async function main() {
  const vars = loadEnv();
  const targets = [
    { url: vars.DATABASE_URL, orgId: "org-shared", docs: POLICY_SETS["org-shared"] },
    { url: vars.ENTERPRISE_DATABASE_URL, orgId: "org-enterprise", docs: POLICY_SETS["org-enterprise"] },
    { url: vars.PROD_CONNECTOR_DATABASE_URL, orgId: "org-shared", docs: POLICY_SETS["org-shared"] },
    { url: vars.PROD_ENTERPRISE_CONNECTOR_DATABASE_URL, orgId: "org-enterprise", docs: POLICY_SETS["org-enterprise"] },
  ].filter((t) => Boolean(t.url));

  for (const t of targets) {
    await seedAndEmbedDb(vars, t.url, t.orgId, t.docs);
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("embed.mjs")) {
  main().catch((err) => {
    console.error("Embed failed:", err);
    process.exit(1);
  });
}
