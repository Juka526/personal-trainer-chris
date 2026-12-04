import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { TOOLS } from "../src/mcp/tools.js";
import { UI_RESOURCES } from "../src/ui/index.js";
import { GUIDE } from "../src/ui/guide.js";

// #81: guidebook card with "try it" buttons, on list_features.
const URI = "ui://pt-chris/guide.html";
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const mcp = async (method, params) => (await (await handleMcp(rpc(method, params), { env: { DB: null }, userId: "u1", scopes: ["mcp:read"] })).json()).result;
const items = GUIDE.flatMap((g) => g.items);

test("guide covers every tool and feature exactly once (a new feature without a guide entry fails here)", () => {
  const names = TOOLS.map((t) => t.name).filter((n) => !["list_features", "run_feature"].includes(n)).sort();
  assert.deepEqual(items.map((i) => i.tool).sort(), names);
});

test("guide entries: Korean title and one-line what; a try sentence only for non-destructive tools", () => {
  for (const i of items) {
    const t = TOOLS.find((x) => x.name === i.tool);
    assert.ok(i.title && i.what, i.tool);
    if (t.annotations?.destructiveHint || i.noTry) assert.equal(i.try, undefined, `${i.tool} must not have a one-tap try`);
    else assert.ok(typeof i.try === "string" && i.try.length > 0 && i.try.length <= 60, i.tool);
    if (t.scope === "mcp:write" && i.try) assert.doesNotMatch(i.try, /\d/, `${i.tool}: a one-tap try must not save made-up values`);
  }
  assert.ok(items.find((i) => i.tool === "link_health").noTry, "link_health revokes the old token: no one-tap try");
  for (const g of GUIDE) assert.ok(g.group && g.items.length, g.group);
});

test("list_features renders the guide card", async () => {
  const { tools } = await mcp("tools/list");
  assert.deepEqual(tools.find((t) => t.name === "list_features")._meta, { ui: { resourceUri: URI } });
  assert.ok(UI_RESOURCES.has(URI));
});

test("guide card: try sends the sentence to the chat with ui/message, falls back to showing it", () => {
  const html = UI_RESOURCES.get(URI).html();
  assert.match(html, /"ui\/message", \{ role: "user", content: \[\{ type: "text", text \}\] \}/);
  assert.match(html, /채팅에 이렇게 입력해 보세요/);
  for (const i of items) assert.ok(html.includes(JSON.stringify(i.title)), i.tool);
});

test("instructions and list_features tell the model to show the guide for 'what can you do'", async () => {
  const { instructions } = await mcp("initialize", { protocolVersion: "2025-06-18" });
  assert.match(instructions, /list_features/);
  assert.match(instructions, /guide/i);
  const { tools } = await mcp("tools/list");
  assert.match(tools.find((t) => t.name === "list_features").description, /guide/i);
});
