# Step 00: Readiness Check Notes

- **Fork:** https://github.com/alihashmi2288/learn-mcp
- **Local Clone:** `c:\Users\umerh\Desktop\Bootcamp\learn-mcp`
- **Upstream:** `https://github.com/panaversity/learn-mcp.git`

## Tool Versions

| Tool | Version | Status |
| :--- | :--- | :--- |
| `node` | `v24.22.3` | Pass (>= 24.22.1 required) |
| `npm` | `11.6.2` | Pass |
| `git` | `2.47.0.windows.2` | Pass |
| `npx wrangler` | `4.171.0` | Pass |

## Seven Readiness Checks

| Check | Passed? | What I read |
| :--- | :--- | :--- |
| 1. Git and GitHub | Yes | Forked `panaversity/learn-mcp` to `alihashmi2288/learn-mcp`, cloned locally, verified `origin` and `upstream` remotes. |
| 2. The terminal | Yes | Verified `node`, `npm`, `git`, and `npx wrangler` versions in PowerShell and environment variable scoping. |
| 3. Reading TypeScript | Yes | Reviewed TypeScript tool function signatures, Zod validation, and error handling patterns. |
| 4. HTTP, JSON and APIs | Yes | Reviewed Streamable HTTP `/mcp` endpoint, JSON-RPC payloads, and HTTP status codes. |
| 5. SQL basics | Yes | Reviewed relational tables, primary/foreign keys, and basic `SELECT`/`INSERT`/`UPDATE` queries. |
| 6. Keeping secrets safe | Yes | Configured `.dev.vars` (gitignored) vs `wrangler secret put` rules; zero secrets in git. |
| 7. Working with AI coding agent | Yes | Configured project overview, hackathon tracker, plan-before-act workflow, and human-in-the-loop git review. |

## Reflection

- **What I learned:** Setting up a clean fork with `upstream` tracking, why Node `>=24.22.1` is required for MCP Inspector, and how `.dev.vars` + `wrangler secret put` keep secrets out of public forks.
- **What was hard and how I got past it:** Upgrading Node.js from `v24.21.0` cleanly without leaving conflicting versions and authenticating `gh` CLI in the integrated terminal; resolved by running `gh auth login` interactively and verifying `v24.22.3` via `winget`.
- **What I will learn next on my own:** Building and deploying the minimal remote MCP server on Cloudflare Workers in Step 01 and testing it inside both Claude and ChatGPT.
