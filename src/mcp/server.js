import { TOOLS, isFeature, FEATURE_HINT, FEATURE_PREFER, featureCatalog } from "./tools.js";
import { UI_MIME, UI_RESOURCES, uiUri } from "../ui/index.js";
import { HEALTH_CONSENT_NOTICE } from "../auth/consents.js";

// Tools that stay open to an account without the health-data consent: deleting one's data must never require that
// consent, an inquiry is the other way out, and the feature list holds no records (review of 787b9f2).
export const HEALTH_FREE_TOOLS = new Set(["delete_my_data", "submit_inquiry", "list_features"]);

// MCP has no onboarding hook, so the server tells the model to ask once. Repeated in tool descriptions
// because clients may ignore this.
const INSTRUCTIONS =
  "Make the first call of every pt-chris conversation get_profile. Clients that render its card show the saved profile with only the empty fields open for input: if anything is missing there, ask the user to fill in the card instead of asking field by field. In clients without the card, ask for missing fields (sex, birth year, height) and save them with set_profile before giving plans or macros. calc_macros fills sex, age, height and weight from the saved profile and latest measurement, so don't ask again for values already saved. " +
  "For calories or nutrients of a Korean food or dish, call search_food instead of web search. When the user says what they ate, save it with log_meal (search_food first for the food_code; only for foods not in the DB, use values found on the web with their source_url). For '오늘 뭐 해?' or a daily check-in, call get_today. " +
  "When the user asks what pt-chris can do or how to use it, call list_features: clients with UI show a guide card. " +
  "get_today and log_sets return a short Korean `say` line: in voice-only clients such as the Apple Watch app, answer with it instead of a long summary. " + FEATURE_HINT;

// #52: one usage_events row per call to a known tool, success or not. Name only, never arguments or results.
// run_feature is recorded as the feature it runs, only when run_feature would run it (isFeature: not a
// gateway, not destructive). Refused names stay "run_feature" so no deletion is counted that never happened.
const usageName = (tool, args) =>
  tool.name === "run_feature" && TOOLS.some((t) => t.name === args?.name && isFeature(t)) ? args.name : tool.name;
async function recordUsage(db, userId, toolName) {
  try {
    await db.prepare("INSERT INTO usage_events (user_id, tool_name, created_at) VALUES (?, ?, ?)").bind(userId, toolName, new Date().toISOString()).run();
  } catch { /* metrics must never break a tool call */ }
}

const reply =(id, result) => Response.json({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => Response.json({ jsonrpc: "2.0", id, error: { code, message } });

// healthConsent: false for a grant without the health-data consent (index.js); callers that don't say are trusted.
export async function handleMcp(request, { env, userId, scopes, healthConsent = true }) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let msg;
  try { msg = await request.json(); } catch { return fail(null, -32700, "parse_error"); }
  const { id, method } = msg ?? {};
  const params = msg?.params ?? {};
  if (id === undefined) return new Response(null, { status: 202 }); // notification

  if (method === "initialize") {
    return reply(id, {
      protocolVersion: params.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "personal-trainer-chris", version: "0.2.0" },
      instructions: `${INSTRUCTIONS}\n${FEATURE_PREFER}\n${featureCatalog()}`,
    });
  }
  if (method === "ping") return reply(id, {});
  // expose: "feature" entries stay out of tools/list (and direct calls) so adding one never needs a reconnect.
  const tools = TOOLS.filter((t) => (t.expose ?? "tool") === "tool");
  if (method === "tools/list") {
    // #62: MCP Apps. `ui` links a view; clients without UI support ignore _meta and use the text.
    return reply(id, { tools: tools.map(({ name, description, inputSchema, annotations, ui }) =>
      ({ name, description, inputSchema, annotations, ...(ui ? { _meta: { ui: { resourceUri: uiUri(ui) } } } : {}) })) });
  }
  if (method === "resources/list") {
    return reply(id, { resources: [...UI_RESOURCES].map(([uri, r]) => ({ uri, name: r.name, description: r.description, mimeType: UI_MIME })) });
  }
  if (method === "resources/read") {
    if (typeof params.uri !== "string") return fail(id, -32602, "invalid_uri");
    const r = UI_RESOURCES.get(params.uri);
    if (!r) return fail(id, -32002, "resource_not_found");
    return reply(id, { contents: [{ uri: params.uri, mimeType: UI_MIME, text: r.html(), _meta: { ui: { prefersBorder: true } } }] });
  }
  if (method === "tools/call") {
    const tool = tools.find((t) => t.name === params.name);
    if (!tool) return reply(id, { content: [{ type: "text", text: "unknown_tool" }], isError: true });
    await recordUsage(env.DB, userId, usageName(tool, params.arguments));
    if (!scopes.includes(tool.scope)) return reply(id, { content: [{ type: "text", text: "insufficient_scope" }], isError: true });
    if (!healthConsent && !HEALTH_FREE_TOOLS.has(tool.name)) return reply(id, { content: [{ type: "text", text: HEALTH_CONSENT_NOTICE }], isError: true });
    try { return reply(id, await tool.run(params.arguments ?? {}, { env, userId, scopes, origin: new URL(request.url).origin })); }
    catch { return reply(id, { content: [{ type: "text", text: "internal_error" }], isError: true }); }
  }
  return fail(id, -32601, "method_not_found");
}
