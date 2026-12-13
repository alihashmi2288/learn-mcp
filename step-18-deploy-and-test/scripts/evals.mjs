import fs from "node:fs";
import path from "node:path";

/**
 * Step 17 Eval Runner (`npm run evals`)
 *
 * Part 1 (Choice-only eval):
 *   Reads `evals/prompts.json` and (if ANTHROPIC_API_KEY + MCP_SERVER_URL + MCP_ACCESS_TOKEN
 *   are set) fetches `tools/list` from the staging MCP server and sends each prompt to the
 *   Claude Messages API to verify which tool and argument keys Claude picks, without running
 *   the tool handlers.
 *
 * Part 2 (Read-only MCP connector eval):
 *   Runs a short subset of `read_only: true` prompts through the Claude API MCP connector
 *   against the staging server to verify real end-to-end tool execution.
 *
 * When ANTHROPIC_API_KEY is absent (zero-cost workflow), validates `evals/prompts.json`
 * completeness and prints the manual-pass instructions per docs/quratulain-zero-cost-ai-workflow.md.
 */

function loadDevVars() {
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  const vars = new Map(Object.entries(process.env));
  if (fs.existsSync(devVarsPath)) {
    const raw = fs.readFileSync(devVarsPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx > 0 && !vars.has(trimmed.slice(0, idx))) {
        vars.set(trimmed.slice(0, idx), trimmed.slice(idx + 1));
      }
    }
  }
  return vars;
}

async function fetchToolsList(mcpUrl, accessToken) {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
  if (!res.ok) {
    throw new Error(`tools/list failed with HTTP ${res.status}: ${await res.text()}`);
  }
  const text = await res.text();
  const dataLine = text
    .split(/\r?\n/)
    .find((line) => line.startsWith("data:"))
    ?.slice(5)
    .trim();
  const json = JSON.parse(dataLine ?? text);
  return json.result?.tools ?? [];
}

async function callClaudeChoiceOnly(apiKey, model, tools, promptText) {
  const claudeTools = tools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    input_schema: t.inputSchema ?? { type: "object", properties: {} },
  }));

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 512,
      tools: claudeTools,
      messages: [{ role: "user", content: promptText }],
    }),
  });

  if (!res.ok) {
    throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
  }
  const body = await res.json();
  const toolUse = (body.content ?? []).find((b) => b.type === "tool_use");
  return {
    chosenTool: toolUse?.name ?? null,
    chosenArgs: toolUse?.input ?? {},
  };
}

async function callClaudeMcpConnector(apiKey, model, mcpUrl, accessToken, promptText) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "mcp-client-2025-11-20",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      mcp_servers: [
        {
          type: "url",
          url: mcpUrl,
          name: "stockroom",
          ...(accessToken ? { authorization_token: accessToken } : {}),
        },
      ],
      messages: [{ role: "user", content: promptText }],
    }),
  });

  if (!res.ok) {
    throw new Error(`Anthropic MCP connector error ${res.status}: ${await res.text()}`);
  }
  const body = await res.json();
  const toolUse = (body.content ?? []).find(
    (b) => b.type === "mcp_tool_use" || b.type === "tool_use"
  );
  return {
    chosenTool: toolUse?.name ?? null,
    chosenArgs: toolUse?.input ?? {},
  };
}

async function main() {
  const promptsPath = path.resolve(process.cwd(), "evals", "prompts.json");
  const prompts = JSON.parse(fs.readFileSync(promptsPath, "utf8"));

  if (!Array.isArray(prompts) || prompts.length < 30) {
    throw new Error(`Expected at least 30 eval prompts, found ${prompts.length}`);
  }

  // Validate prompt structure
  const seenTools = new Set();
  for (const p of prompts) {
    if (!p.id || !p.prompt || !p.expected_tool || !Array.isArray(p.expected_args_keys)) {
      throw new Error(`Invalid prompt schema at ${JSON.stringify(p)}`);
    }
    seenTools.add(p.expected_tool);
  }
  console.log(`Validated ${prompts.length} eval prompts across ${seenTools.size} distinct tools.`);

  const vars = loadDevVars();
  const apiKey = vars.get("ANTHROPIC_API_KEY");
  const mcpUrl = vars.get("EVAL_MCP_URL") ?? vars.get("MCP_SERVER_URL");
  const accessToken = vars.get("EVAL_MCP_TOKEN");
  const model = vars.get("EVAL_MODEL") ?? "claude-sonnet-4-20250514";

  if (!apiKey || !mcpUrl) {
    console.log(
      "\n[Zero-Cost Mode] ANTHROPIC_API_KEY or EVAL_MCP_URL not set in .dev.vars."
    );
    console.log(
      "Skipping automated Claude API call. Run the 30-prompt manual pass in claude.ai / Claude Desktop and ChatGPT, and record results in evals/results.md."
    );
    return;
  }

  console.log(`\nPart 1: Choice-only eval against ${mcpUrl} using ${model}...`);
  const tools = await fetchToolsList(mcpUrl, accessToken);
  let passed = 0;
  const rows = [];

  for (const item of prompts) {
    const { chosenTool, chosenArgs } = await callClaudeChoiceOnly(
      apiKey,
      model,
      tools,
      item.prompt
    );
    const argsOk = item.expected_args_keys.every((k) => k in chosenArgs);
    const ok = chosenTool === item.expected_tool && argsOk;
    if (ok) passed += 1;
    rows.push({
      id: item.id,
      expected: item.expected_tool,
      actual: chosenTool ?? "(none)",
      argsOk,
      ok,
    });
  }

  console.log(`Part 1 score: ${passed}/${prompts.length}`);
  for (const r of rows) {
    console.log(
      `${r.ok ? "PASS" : "FAIL"} ${r.id}: expected=${r.expected}, actual=${r.actual}, argsOk=${r.argsOk}`
    );
  }

  const readOnlySubset = prompts.filter((p) => p.read_only).slice(0, 5);
  console.log(
    `\nPart 2: Live read-only MCP connector eval (${readOnlySubset.length} prompts) via Claude API...`
  );
  let connectorPassed = 0;
  const connectorRows = [];
  for (const item of readOnlySubset) {
    const { chosenTool, chosenArgs } = await callClaudeMcpConnector(
      apiKey,
      model,
      mcpUrl,
      accessToken,
      item.prompt
    );
    const argsOk = item.expected_args_keys.every((k) => k in chosenArgs);
    const ok = chosenTool === item.expected_tool && argsOk;
    if (ok) connectorPassed += 1;
    connectorRows.push({
      id: item.id,
      expected: item.expected_tool,
      actual: chosenTool ?? "(none)",
      argsOk,
      ok,
    });
  }
  console.log(`Part 2 MCP connector score: ${connectorPassed}/${readOnlySubset.length}`);

  fs.writeFileSync(
    path.resolve(process.cwd(), "evals", "results.json"),
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        model,
        mcpUrl,
        part1: { passed, total: prompts.length, rows },
        part2: { passed: connectorPassed, total: readOnlySubset.length, rows: connectorRows },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("Eval runner failed:", err.message);
  process.exit(1);
});
