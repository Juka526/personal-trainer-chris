import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { TOOLS } from "../src/mcp/tools.js";

// #35: feature-only entries are invisible in tools/list, and models with web search never feel the need to
// call list_features. So every feature's name + summary must reach the model in initialize.instructions
// and in run_feature's description.
const rpc = (method, params = {}) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const mcp = async (method, params) => (await (await handleMcp(rpc(method, params), { env: {}, userId: "u1", scopes: ["mcp:read"] })).json()).result;
const FEATURES = TOOLS.filter((t) => t.expose === "feature");

test("every feature has a short summary", () => {
  assert.ok(FEATURES.length >= 4);
  for (const f of FEATURES) assert.ok(typeof f.summary === "string" && f.summary.length > 0 && f.summary.length <= 120, f.name);
});

test("initialize instructions name every feature with its summary, and say to prefer them over web search", async () => {
  const { instructions } = await mcp("initialize");
  for (const f of FEATURES) {
    assert.ok(instructions.includes(f.name), f.name);
    assert.ok(instructions.includes(f.summary), f.name);
  }
  assert.match(instructions, /web search/);
  assert.match(instructions, /run_feature/);
});

test("run_feature's description lists every feature", async () => {
  const rf = (await mcp("tools/list")).tools.find((t) => t.name === "run_feature");
  for (const f of FEATURES) assert.ok(rf.description.includes(`${f.name}: ${f.summary}`), f.name);
});
