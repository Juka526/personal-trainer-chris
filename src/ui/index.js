// #62: MCP Apps UI resources (spec 2026-01-26). A tool links one with _meta.ui.resourceUri (see `ui` in TOOLS);
// the host reads it with resources/read and renders it in a sandboxed iframe or a mobile WebView.
import { weightView, mealView, todayView, profileView } from "./views.js";

export const UI_MIME = "text/html;profile=mcp-app";

const entries = [
  ["weight", "체중 추이", "Weight trend chart for get_body_history", weightView],
  ["meal", "식사 기록", "Saved meal, today's calories against the target and macros left, for log_meal", mealView],
  ["profile", "프로필", "Saved profile with only the empty fields open for input, and the daily target, for get_profile", profileView],
  ["today", "오늘", "Today at a glance and a workout mode to log sets with steppers, for get_today", todayView],
];

export const uiUri = (key) => `ui://pt-chris/${key}.html`;

// uri -> { name, description, html() }; html is built once per isolate.
export const UI_RESOURCES = new Map(entries.map(([key, name, description, build]) => {
  let cached;
  return [uiUri(key), { name, description, html: () => (cached ??= build()) }];
}));
