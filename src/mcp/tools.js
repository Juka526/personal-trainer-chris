import { validateBody, validateId } from "../lib/validate.js";
import { calcMacros } from "./macros.js";

const text = (t, isError) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

export const TOOLS = [
  {
    name: "log_body_measurement",
    scope: "mcp:write",
    description:
      "Save one body measurement for the user (weight, skeletal muscle mass, body fat). Values may come from what the user typed or from a screenshot of an InBody result or another app. Read the values carefully and confirm them with the user before calling. Units: kg and percent (convert lb to kg first). At least one metric is required. date is the measurement date, YYYY-MM-DD; ask the user if unsure.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "Measurement date YYYY-MM-DD" },
        measured_at: { type: "string", description: "Optional ISO time of day, for multiple measurements in one day" },
        weight_kg: { type: "number" },
        skeletal_muscle_kg: { type: "number" },
        body_fat_pct: { type: "number" },
        body_fat_kg: { type: "number" },
        source: { type: "string", enum: ["chat_text", "chat_screenshot"], description: "chat_screenshot if read from an image" },
        device: { type: "string", description: "e.g. 'InBody 770' or 'home scale'. Different devices are not directly comparable." },
      },
      required: ["date"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateBody(args);
      if (!v.ok) return text(v.error, true);
      const d = v.value;
      await env.DB.prepare(
        `INSERT INTO body_measurements (user_id, date, measured_at, weight_kg, skeletal_muscle_kg, body_fat_pct, body_fat_kg, source, device, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(userId, d.date, d.measured_at ?? null, d.weight_kg ?? null, d.skeletal_muscle_kg ?? null,
             d.body_fat_pct ?? null, d.body_fat_kg ?? null, d.source, d.device ?? null, new Date().toISOString()).run();
      return text(`saved ${d.date}`);
    },
  },
  {
    name: "get_body_history",
    scope: "mcp:read",
    description: "List the user's saved body measurements for the last N days (default 30, max 365), oldest first. Compare values from the same device only.",
    inputSchema: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 365 } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const days = Number.isInteger(args.days) && args.days >= 1 && args.days <= 365 ? args.days : 30;
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      const { results } = await env.DB.prepare(
        `SELECT id, date, measured_at, weight_kg, skeletal_muscle_kg, body_fat_pct, body_fat_kg, source, device
         FROM body_measurements WHERE user_id = ? AND date >= ? ORDER BY date, measured_at`,
      ).bind(userId, since).all();
      return text(JSON.stringify(results));
    },
  },
  {
    name: "delete_body_measurement",
    scope: "mcp:write",
    description: "Delete ONE body measurement by id (get it from get_body_history). Confirm the date and values with the user before calling. Cannot be undone.",
    inputSchema: { type: "object", properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateId(args.id);
      if (!v.ok) return text(v.error, true);
      const r = await env.DB.prepare("DELETE FROM body_measurements WHERE id = ? AND user_id = ?").bind(v.value, userId).run();
      // Same answer for missing and someone else's id, so existence doesn't leak.
      return r.meta.changes ? text(`deleted ${v.value}`) : text("not_found", true);
    },
  },
  {
    name: "calc_macros",
    scope: "mcp:read",
    description: "Estimate daily calories and macros (Mifflin-St Jeor, activity factor, goal adjustment; protein 2.2 g/kg, fat 0.8 g/kg). A rough estimate, not medical advice. Nothing is saved.",
    inputSchema: {
      type: "object",
      properties: {
        sex: { type: "string", enum: ["male", "female"] },
        age: { type: "integer" }, height_cm: { type: "number" }, weight_kg: { type: "number" },
        activity: { type: "string", enum: ["sedentary", "light", "moderate", "high", "athlete"] },
        goal: { type: "string", enum: ["cut", "maintain", "bulk"] },
      },
      required: ["sex", "age", "height_cm", "weight_kg", "activity", "goal"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args) {
      try { return text(JSON.stringify(calcMacros(args))); } catch (e) { return text(e.message, true); }
    },
  },
  {
    name: "delete_my_data",
    scope: "mcp:write",
    description: "Permanently delete ALL of this user's saved data (measurements, health records, tokens, account). Cannot be undone. Only call after the user clearly asks for it, with confirm=true.",
    inputSchema: { type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      if (args.confirm !== true) return text("confirm_required", true);
      for (const sql of [
        "DELETE FROM body_measurements WHERE user_id = ?",
        "DELETE FROM health_daily WHERE user_id = ?",
        "DELETE FROM ingest_tokens WHERE user_id = ?",
        "DELETE FROM consents WHERE user_id = ?",
        "DELETE FROM users WHERE id = ?",
      ]) await env.DB.prepare(sql).bind(userId).run();
      return text("deleted");
    },
  },
];
