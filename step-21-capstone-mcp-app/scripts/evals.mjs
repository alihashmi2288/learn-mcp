import fs from "node:fs";
import path from "node:path";

/**
 * Step 21 Capstone Eval Runner (`npm run evals`)
 *
 * Supports:
 *   1. Claude API (`ANTHROPIC_API_KEY`):
 *      - Part 1: Choice-only eval via Messages API using live `tools/list`.
 *      - Part 2: Read-only MCP connector eval via `mcp_servers` + `anthropic-beta`.
 *   2. Gemini API (`GEMINI_API_KEY`, honest fallback when ANTHROPIC_API_KEY is unavailable):
 *      - Part 1: Choice-only eval via Gemini `generateContent` function calling using live `tools/list`.
 *      - Part 2: Read-only live execution eval calling real `tools/call` on the live `/mcp` server.
 *
 * When neither API key is set (zero-cost workflow), validates `evals/prompts.json`
 * completeness and prints manual-pass instructions.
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

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseMcpResponse(text) {
  const dataLine = text
    .split(/\r?\n/)
    .find((line) => line.startsWith("data:"))
    ?.slice(5)
    .trim();
  return JSON.parse(dataLine ?? text);
}

async function mcpRpc(mcpUrl, accessToken, method, params = {}) {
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
      method,
      params,
    }),
  });
  if (!res.ok) {
    throw new Error(`${method} failed with HTTP ${res.status}: ${await res.text()}`);
  }
  return parseMcpResponse(await res.text());
}

async function fetchToolsList(mcpUrl, accessToken) {
  const json = await mcpRpc(mcpUrl, accessToken, "tools/list", {});
  return json.result?.tools ?? [];
}

function sanitizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== "object") {
    return { type: "object", properties: {} };
  }
  if (Array.isArray(schema)) {
    return schema.map(sanitizeSchemaForGemini);
  }
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "$schema" || key === "additionalProperties" || key === "default") {
      continue;
    }
    if (key === "properties" && value && typeof value === "object") {
      const props = {};
      for (const [pk, pv] of Object.entries(value)) {
        props[pk] = sanitizeSchemaForGemini(pv);
      }
      out.properties = props;
    } else if (key === "items") {
      out.items = sanitizeSchemaForGemini(value);
    } else {
      out[key] = value;
    }
  }
  if (!out.type && out.properties) {
    out.type = "object";
  }
  return out;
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

async function callGeminiGenerate(apiKey, model, payload, retries = 3) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status === 429 && attempt < retries) {
      await sleep(15_000 * attempt);
      continue;
    }
    if (!res.ok) {
      throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
    }
    return await res.json();
  }
  throw new Error("Gemini API retry limit reached");
}

async function callGeminiChoiceOnly(apiKey, model, tools, promptText) {
  const functionDeclarations = tools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    parameters: sanitizeSchemaForGemini(t.inputSchema),
  }));

  const body = await callGeminiGenerate(apiKey, model, {
    contents: [{ role: "user", parts: [{ text: promptText }] }],
    tools: [{ functionDeclarations }],
    toolConfig: { functionCallingConfig: { mode: "AUTO" } },
    generationConfig: { temperature: 0 },
  });

  const parts = body.candidates?.[0]?.content?.parts ?? [];
  const fnCall = parts.find((p) => p.functionCall)?.functionCall;
  return {
    chosenTool: fnCall?.name ?? null,
    chosenArgs: fnCall?.args ?? {},
  };
}

async function callGeminiLiveMcp(apiKey, model, tools, mcpUrl, accessToken, promptText) {
  const choice = await callGeminiChoiceOnly(apiKey, model, tools, promptText);
  if (!choice.chosenTool) {
    return { ...choice, toolResultOk: false };
  }
  const rpcRes = await mcpRpc(mcpUrl, accessToken, "tools/call", {
    name: choice.chosenTool,
    arguments: choice.chosenArgs,
  });
  const toolResultOk = !rpcRes.error && !rpcRes.result?.isError;
  return { ...choice, toolResultOk };
}

async function main() {
  const promptsPath = path.resolve(process.cwd(), "evals", "prompts.json");
  const prompts = JSON.parse(fs.readFileSync(promptsPath, "utf8"));

  if (!Array.isArray(prompts) || prompts.length < 30) {
    throw new Error(`Expected at least 30 eval prompts, found ${prompts.length}`);
  }

  const seenTools = new Set();
  for (const p of prompts) {
    if (!p.id || !p.prompt || !p.expected_tool || !Array.isArray(p.expected_args_keys)) {
      throw new Error(`Invalid prompt schema at ${JSON.stringify(p)}`);
    }
    seenTools.add(p.expected_tool);
  }
  console.log(`Validated ${prompts.length} eval prompts across ${seenTools.size} distinct tools.`);

  const vars = loadDevVars();
  const anthropicKey = vars.get("ANTHROPIC_API_KEY");
  const geminiKey = vars.get("GEMINI_API_KEY");
  const mcpUrl = vars.get("EVAL_MCP_URL") ?? vars.get("MCP_SERVER_URL");
  const accessToken = vars.get("EVAL_MCP_TOKEN");

  const useProvider = anthropicKey ? "anthropic" : geminiKey ? "gemini" : null;
  if (!useProvider || !mcpUrl) {
    console.log(
      "\n[Zero-Cost Mode] Neither ANTHROPIC_API_KEY nor GEMINI_API_KEY (with EVAL_MCP_URL) is set in .dev.vars."
    );
    console.log(
      "Skipping automated API call. Run the 30-prompt manual pass in claude.ai / Claude Desktop and ChatGPT, and record results in evals/results.md."
    );
    return;
  }

  const model =
    useProvider === "anthropic"
      ? (vars.get("EVAL_MODEL") ?? "claude-sonnet-4-20250514")
      : (vars.get("GEMINI_MODEL") ?? "gemini-3.5-flash-lite");

  console.log(`\nProvider: ${useProvider} | Model: ${model} | Live MCP URL: ${mcpUrl}`);
  const tools = await fetchToolsList(mcpUrl, accessToken);
  console.log(`Fetched ${tools.length} live tools from ${mcpUrl}.`);

  console.log(`\nPart 1: Choice-only eval (${prompts.length} prompts)...`);
  let passed = 0;
  const rows = [];

  for (const item of prompts) {
    const { chosenTool, chosenArgs } =
      useProvider === "anthropic"
        ? await callClaudeChoiceOnly(anthropicKey, model, tools, item.prompt)
        : await callGeminiChoiceOnly(geminiKey, model, tools, item.prompt);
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
    if (useProvider === "gemini") {
      await sleep(1500);
    }
  }

  console.log(`Part 1 score: ${passed}/${prompts.length}`);
  for (const r of rows) {
    console.log(
      `${r.ok ? "PASS" : "FAIL"} ${r.id}: expected=${r.expected}, actual=${r.actual}, argsOk=${r.argsOk}`
    );
  }

  const readOnlySubset = prompts.filter((p) => p.read_only).slice(0, 5);
  console.log(
    `\nPart 2: Live read-only MCP eval (${readOnlySubset.length} prompts) via ${useProvider}...`
  );
  let connectorPassed = 0;
  const connectorRows = [];
  for (const item of readOnlySubset) {
    const res =
      useProvider === "anthropic"
        ? await callClaudeMcpConnector(anthropicKey, model, mcpUrl, accessToken, item.prompt)
        : await callGeminiLiveMcp(geminiKey, model, tools, mcpUrl, accessToken, item.prompt);
    const argsOk = item.expected_args_keys.every((k) => k in res.chosenArgs);
    const execOk = useProvider === "anthropic" ? true : Boolean(res.toolResultOk);
    const ok = res.chosenTool === item.expected_tool && argsOk && execOk;
    if (ok) connectorPassed += 1;
    connectorRows.push({
      id: item.id,
      expected: item.expected_tool,
      actual: res.chosenTool ?? "(none)",
      argsOk,
      execOk,
      ok,
    });
    if (useProvider === "gemini") {
      await sleep(1500);
    }
  }
  console.log(`Part 2 live score: ${connectorPassed}/${readOnlySubset.length}`);

  const outPayload = {
    timestamp: new Date().toISOString(),
    provider: useProvider,
    model,
    mcpUrl,
    ...(useProvider === "gemini"
      ? {
          disclosure:
            "Honest substitute run: Gemini API was used instead of the paid Claude API MCP connector because an ANTHROPIC_API_KEY was not available. Tool schemas and Part 2 tool calls were executed live against the deployed Worker.",
        }
      : {}),
    part1: { passed, total: prompts.length, rows },
    part2: { passed: connectorPassed, total: readOnlySubset.length, rows: connectorRows },
  };

  fs.writeFileSync(
    path.resolve(process.cwd(), "evals", "results.json"),
    JSON.stringify(outPayload, null, 2)
  );
  console.log(`\nSaved eval results to evals/results.json`);
}

main().catch((err) => {
  console.error("Eval runner failed:", err.message);
  process.exit(1);
});
