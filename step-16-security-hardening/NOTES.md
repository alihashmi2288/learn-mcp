https://learn-mcp-step-16.hashmi-ali2288.workers.dev/mcp

# Step 16: Security Hardening for MCP Servers

## Summary
- Wrote the full threat model, ranked risks, mitigations, proving tests, and secret rotation runbook in `SECURITY.md`.
- Added `src/security.ts` with:
  - Token issuer, audience (`${origin}/mcp`), and expiry verification (`verifyTokenClaims`), plus per-tool scope checking via MCP SDK v2's `requireScopes` (`checkRequiredScopes`).
  - Sealed elicitation + two-call fallback confirmations for destructive tools (`remove_member`, `clear_draft`) using `createRequestStateCodec` with `REQUEST_STATE_SECRET` (HMAC-SHA256, 300s TTL) bound to `orgId:userId:toolName:argsHash`.
  - Untrusted data framing (`frameUntrustedText`) on external/DB/event outputs so injected instructions are delimited as data.
  - Structured audit logging (`logAuditEvent`) recording `{ timestamp, orgId, userId, toolName, durationMs, outcome }` with zero secrets or PII.
- Tightened input schemas and verified all 11 test suites (40/40 tests passed, including `test/security.test.ts` proving wrong-audience/issuer/expired token rejection, tampered/changed-arg/expired/cross-company confirmation rejection, prompt-injection resistance, oversized input rejection, and secret-free audit logs).

## Reflection
- Learned how `createRequestStateCodec` seals confirmation state in a stateless Worker so destructive tool approvals cannot be forged, expired, altered, or replayed across users or companies.
- Binding `sessionId` to `orgId:userId:toolName:argsHash` in `createRequestStateCodec` made argument-tampering and cross-tenant replay checks concise and type-safe.
- Next, I will build the evaluation harness, latency/error logging, and observability metrics in Step 17.
