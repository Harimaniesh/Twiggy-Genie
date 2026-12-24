// End-to-end live MCP + REST verifier for any local or deployed HTTPS Twiggy Genie URL.
// Usage: npm run verify:live -- https://your-app.onrender.com
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const rawUrl = process.argv[2] || "http://127.0.0.1:3000";
const baseUrl = rawUrl.replace(/\/+$/, "");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    const detail = await fn();
    passed += 1;
    console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (err) {
    failed += 1;
    console.log(`[FAIL] ${name} — ${err?.message || err}`);
  }
}

console.log(`=== Twiggy Genie Live Verifier: ${baseUrl} ===\n`);

await check("GET /api/health returns 200 ok:true", async () => {
  const r = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(10_000) });
  assert.equal(r.status, 200, `HTTP ${r.status}`);
  const j = await r.json();
  assert.equal(j.ok, true);
  return `v${j.version}, ${j.restaurants} restaurants, ${j.dishes} dishes, runtime=${j.runtime}`;
});

await check("POST /mcp rejects invalid Bearer token (401)", async () => {
  const r = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: "Bearer invalid-test-token" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(r.status, 401, `Expected 401, got ${r.status}`);
  return "401 Unauthorized";
});

let token = "";
await check("POST /api/eval/token creates isolated user token", async () => {
  const r = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(r.status, 200, `HTTP ${r.status}`);
  const j = await r.json();
  assert.ok(j.token && j.token.length >= 16);
  token = j.token;
  return "Bearer token issued";
});

if (token) {
  let client;
  try {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    client = new Client({ name: "twiggy-live-verifier", version: "1.0.0" });
    await client.connect(transport);

    await check("MCP listTools returns all 8 required tools", async () => {
      const res = await client.listTools();
      const names = res.tools.map((t) => t.name).sort();
      const required = ["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"];
      assert.deepEqual(names, required);
      return names.join(", ");
    });

    await check("MCP listResources & listPrompts work", async () => {
      const res = await client.listResources();
      const prompts = await client.listPrompts();
      assert.ok(res.resources.length >= 3);
      assert.ok(prompts.prompts.some((p) => p.name === "safe_order_assistant"));
      return `${res.resources.length} resources, ${prompts.prompts.length} prompt(s)`;
    });

    await check("MCP guardrail blocks non-veg D0002 for veg user", async () => {
      const res = await client.callTool({ name: "add_to_cart", arguments: { dishId: "D0002", qty: 1 } });
      assert.equal(res.isError, true, "Expected non-veg dish to be rejected");
      return "Diet violation hard-blocked";
    });

    await check("MCP safe flow: add D0001 -> preview_order -> place_order blocked without ID", async () => {
      const addRes = await client.callTool({ name: "add_to_cart", arguments: { dishId: "D0001", qty: 1 } });
      assert.ok(!addRes.isError);
      const badPlace = await client.callTool({ name: "place_order", arguments: { confirmationId: "" } });
      assert.equal(badPlace.isError, true);
      const prev = await client.callTool({ name: "preview_order", arguments: {} });
      const prevJson = JSON.parse(prev.content[0].text);
      assert.ok(prevJson.confirmationId);
      return "confirmationId issued & unconfirmed place_order rejected";
    });
  } catch (err) {
    failed += 1;
    console.log(`[FAIL] MCP Streamable HTTP connect — ${err?.message || err}`);
  } finally {
    await client?.close().catch(() => {});
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
