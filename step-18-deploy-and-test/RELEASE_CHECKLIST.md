# Release Checklist & Rollback Runbook (`learn-mcp-step-18`)

## 1. Pre-Release Gate (Automated in CI)

- [ ] Architecture boundary check passes (`bash scripts/check-architecture.sh`)
- [ ] Widgets build cleanly (`npm run build:widgets`)
- [ ] TypeScript 7 check passes (`npm run typecheck`)
- [ ] Full Workers Vitest suite passes, including `test/tenancy/isolation.test.ts` (`npm test`)
- [ ] Eval prompts pass (`npm run evals`)
- [ ] Deployed to `staging` (`npm run deploy:staging`) and smoke-tested (`/health`, `/mcp`)

## 2. Gradual Rollout & Versioning

1. Upload a new version without shifting 100% traffic immediately (when doing staged rollouts):
   ```bash
   npx wrangler versions upload
   npx wrangler versions list
   ```
2. Promote or deploy to production:
   ```bash
   npm run deploy:production
   ```
3. Verify `GET /health` returns `"status": "ok"` and `"service": "learn-mcp-step-18"`.

## 3. Post-Release Monitoring (First 60 Minutes)

Watch **Cloudflare Workers Logs & Metrics** (`observability.enabled = true`, `head_sampling_rate = 1`):
- **Error spike:** Filter for `"status":"error"` or `"status":"denied"` in Workers Logs.
- **Latency spike:** Filter for `"target":"db"` with `durationMs > 2000`.
- **Queue backlog:** Check `learn-mcp-step-18-order-imports-dlq` and `learn-mcp-step-18-events-dlq` depth stays at `0`.

## 4. Rollback Procedure (Fastest Safe Response)

If error rates jump or a regression escapes staging:

```bash
npm run versions:list
npm run rollback:production
```

## 5. Practice Rollback Record

- **Candidate v2 deployed:** `fccde4b7-1ebc-46fb-af16-9a55253b62b6` (`v2 release candidate before practice rollback`)
- **Rollback executed:** `npx wrangler rollback --env production --yes --message "Practice rollback to v1"`
- **Result:** `SUCCESS Worker Version 124ed5c4-de8e-4721-b98e-e872927c32df has been deployed to 100% of traffic.`
- **Post-rollback verification:** `GET https://learn-mcp-step-18.hashmi-ali2288.workers.dev/health` returned `200` (`"environment":"production","status":"ok"`), and `GET /mcp` returned `401` OAuth challenge.
