https://learn-mcp-step-08.hashmi-ali2288.workers.dev/mcp

# Step 08: Search by Meaning with pgvector (Answers That Cite or Abstain)

## Deployed Resources
- **Worker:** `learn-mcp-step-08` (`https://learn-mcp-step-08.hashmi-ali2288.workers.dev/mcp`)
- **D1 Auth DB:** `learn-mcp-step-08-auth` (`abeb4e5d-1116-4883-9b1e-538daae831d0`)
- **KV Namespace:** `TENANT_KV_STEP_08` (`7f57b92e71fd488a9efd95beab645f4f`)
- **Shared Hyperdrive:** `learn-mcp-step-08-shared` (`8b4a9b8c6b684857a80719b07b8c8037`, `--caching-disabled=true`) -> Neon `learn_mcp_step08`
- **Dedicated Enterprise Hyperdrive:** `learn-mcp-step-08-enterprise` (`023bbd6e60b64a918bf6f5c2afc71347`, `--caching-disabled=true`) -> Neon `learn_mcp_step08_enterprise`
- **Workers AI:** `AI` binding (`@cf/baai/bge-m3`, 1,024 dimensions)

## Retrieval Eval & Threshold
- **Eval Question Set:** `evals/retrieval.json` (12 questions across `org-shared` and `org-enterprise`: 10 answerable, 2 off-topic abstentions).
- **Chosen Similarity Threshold:** `0.30` (answerable hits scored `>= 0.331`; off-topic questions scored `<= 0.207`).
- **Results (`npm run eval:retrieval`):** `foundInTop3 = 10/10`, `correctAbstentions = 2/2`.
- **Unit & Integration Tests (`npm test`):** `15/15` passed across `test/pgvector.test.ts` (4/4), `test/tenancy/isolation.test.ts` (5/5), and `test/index.test.ts` (6/6) with `remoteBindings: false` and `USE_TEST_EMBEDDER="true"`.

## Vector Index & Cost Notes
- **HNSW Indexes:** `idx_policy_passages_embedding_hnsw` and `idx_products_embedding_hnsw` use `vector_cosine_ops`. At ~10–1,000 passages, Postgres's planner prefers a sequential scan (fast and exact in < 10 ms); HNSW becomes decisive above ~5,000–10,000 rows per tenant.
- **Storage & Cost Estimate (per 1,000 passages):** Each `vector(1024)` is ~4 KB raw (~6–8 KB with HNSW overhead), so 1,000 passages ≈ 6–8 MB on Neon. Workers AI `@cf/baai/bge-m3` includes 10,000 Neurons/day free and costs fractions of a cent per 1,000 short passages beyond the free tier.

## Project Defence Video
- ⏳ Deferred to `remaining_videos.md` (Defence #2 — to be recorded before Dec 13, 2026).

## Reflection
- **What I learned:** How pgvector stores `vector(1024)` embeddings inside the same tenant-isolated Neon tables under Forced RLS, why both documents and queries must use the same model (`@cf/baai/bge-m3`), and how an explicit similarity threshold turns hallucinations into honest abstentions.
- **What was hard and how I got past it:** Setting the initial threshold too high (`0.42`) caused a valid paraphrase question (`0.331`) to abstain; running `npm run eval:retrieval` against `evals/retrieval.json` let us tune the threshold to `0.30` and achieve `10/10` top-3 hits and `2/2` abstentions.
- **What I will learn next on my own:** How to build interactive Generative UI widgets (MCP Apps) with `registerAppTool` and `registerAppResource` in Step 09.
