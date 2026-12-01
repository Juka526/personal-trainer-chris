import { TOOLS } from "./tools.js";

const reply = (id, result) => Response.json({ jsonrpc: "2.0", id, result });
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
    });
  }
  if (method === "ping") return reply(id, {});
  if (method === "tools/list") {
    return reply(id, { tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
  }
  if (method === "tools/call") {
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) return reply(id, { content: [{ type: "text", text: "unknown_tool" }], isError: true });
    if (!scopes.includes(tool.scope)) return reply(id, { content: [{ type: "text", text: "insufficient_scope" }], isError: true });
    try { return reply(id, await tool.run(params.arguments ?? {}, { env, userId, origin: new URL(request.url).origin })); }
    catch { return reply(id, { content: [{ type: "text", text: "internal_error" }], isError: true }); }
  }
  return fail(id, -32601, "method_not_found");
}
