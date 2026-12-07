import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { embedWithEnv, loadEnv } from "./embed.mjs";

const SIMILARITY_THRESHOLD = 0.30;

async function main() {
  const vars = loadEnv();
  const evalPath = path.resolve(process.cwd(), "evals/retrieval.json");
  const cases = JSON.parse(fs.readFileSync(evalPath, "utf8"));

  let totalAnswerable = 0;
  let foundInTop3 = 0;
  let totalAbstain = 0;
  let correctAbstentions = 0;

  const sharedUrl = vars.DATABASE_URL;
  const entUrl = vars.ENTERPRISE_DATABASE_URL;
  if (!sharedUrl || !entUrl) {
    throw new Error("DATABASE_URL and ENTERPRISE_DATABASE_URL are required for eval:retrieval");
  }

  for (const c of cases) {
    const connStr = c.orgId === "org-enterprise" ? entUrl : sharedUrl;
    const [qVec] = await embedWithEnv(vars, [c.question]);
    const vecStr = `[${qVec.join(",")}]`;

    const client = new pg.Client({ connectionString: connStr });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [c.orgId]);
      const res = await client.query(
        `SELECT document_id, line, content, (1 - (embedding <=> $2::vector))::float AS similarity
         FROM policy_passages
         WHERE org_id = $1
         ORDER BY embedding <=> $2::vector ASC
         LIMIT 3`,
        [c.orgId, vecStr]
      );
      await client.query("COMMIT");

      const top = res.rows;
      const above = top.filter((r) => r.similarity >= SIMILARITY_THRESHOLD);
      const abstained = above.length === 0;

      if (c.expectedDoc === "abstain") {
        totalAbstain++;
        if (abstained) {
          correctAbstentions++;
          console.log(`PASS [abstain] (${c.orgId}): "${c.question}" (topSim=${top[0]?.similarity?.toFixed(3) ?? 0})`);
        } else {
          console.error(`FAIL [abstain] (${c.orgId}): "${c.question}" -> got ${above[0].document_id}:${above[0].line} (${above[0].similarity.toFixed(3)})`);
        }
      } else {
        totalAnswerable++;
        const matched = above.some(
          (r) => r.document_id === c.expectedDoc && r.line === c.expectedLine
        );
        if (matched) {
          foundInTop3++;
          console.log(`PASS [top3] (${c.orgId}): "${c.question}" -> ${c.expectedDoc}:${c.expectedLine}`);
        } else {
          console.error(
            `FAIL [top3] (${c.orgId}): "${c.question}" expected ${c.expectedDoc}:${c.expectedLine}, got ${JSON.stringify(top.map((r) => `${r.document_id}:${r.line}@${r.similarity.toFixed(3)}`))}`
          );
        }
      }
    } finally {
      await client.end();
    }
  }

  console.log(
    `\nRetrieval Eval Summary (threshold=${SIMILARITY_THRESHOLD}): foundInTop3=${foundInTop3}/${totalAnswerable}, correctAbstentions=${correctAbstentions}/${totalAbstain}`
  );
  if (foundInTop3 < totalAnswerable || correctAbstentions < totalAbstain) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Retrieval eval failed:", err);
  process.exit(1);
});
