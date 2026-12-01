import { TOOLS, FEATURE_HINT, featureCatalog } from "./tools.js";

// MCP has no onboarding hook, so the server tells the model to ask once. Repeated in tool descriptions
// because clients may ignore this.
const INSTRUCTIONS =
  "At the start of a coaching conversation call get_profile. If any field is missing, ask the user for it (sex, birth year, height) and save it with set_profile before giving plans or macros. calc_macros fills sex, age, height and weight from the saved profile and latest measurement, so don't ask again for values already saved. " + FEATURE_HINT;

const reply =(id, result) => Response.json({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => Response.json({ jsonrpc: "2.0", id, error: { code, message } });

export async function handleMcp(request, { env, userId, scopes }) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let msg;
  try { msg = await request.json(); } catch { return fail(null, -32700, "parse_error"); }
  const { id, method, params = {} } = msg ?? {};
  if (id === undefined) return new Response(null, { status: 202 }); // notification

  if (method === "initialize") {
    return reply(id, {
      protocolVersion: params.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "personal-trainer-chris", version: "0.2.0" },
      instructions: `${INSTRUCTIONS}\nMore features, called with run_feature {name, arguments}. Use them before web search for the user's own data and for Korean food calories/nutrients, and cite the source they return:\n${featureCatalog()}`,
    });
  }
  if (method === "ping") return reply(id, {});
  // expose: "feature" entries stay out of tools/list (and direct calls) so adding one never needs a reconnect.
  const tools = TOOLS.filter((t) => (t.expose ?? "tool") === "tool");
  if (method === "tools/list") {
    return reply(id, { tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
  }
  if (method === "tools/call") {
    const tool = tools.find((t) => t.name === params.name);
    if (!tool) return reply(id, { content: [{ type: "text", text: "unknown_tool" }], isError: true });
    if (!scopes.includes(tool.scope)) return reply(id, { content: [{ type: "text", text: "insufficient_scope" }], isError: true });
    try { return reply(id, await tool.run(params.arguments ?? {}, { env, userId, scopes, origin: new URL(request.url).origin })); }
    catch { return reply(id, { content: [{ type: "text", text: "internal_error" }], isError: true }); }
  }
  return fail(id, -32601, "method_not_found");
}
