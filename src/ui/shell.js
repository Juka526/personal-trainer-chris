// #62: shared page shell for the MCP Apps views: theme tokens, base styles and the ui/* postMessage bridge.
// No SDK and no network: the whole view is one inline HTML string, so CSP needs no extra domains.
import { movingAvg, linePath, stepValue, saveBatches, seoulToday, saySets, nearestIndex, planRows, profileGaps, profileSave, loadPos, coachPrompt, coachAskLabel, stepperSet, topLifts, markAllDone } from "./logic.js";

// Structure colors come from the host (--color-*, Claude and ChatGPT both send them); the fallbacks are used where
// the host sends none, light by default and dark by prefers-color-scheme or the host theme.
// Direction (unslop): calm, exact, a little warm. World: a gym whiteboard and weight plates. One accent, plate green.
const CSS = `
:root {
  --f-bg: #ffffff; --f-bg2: #f5f4ed; --f-text: #141413; --f-text2: #5e5d59; --f-text3: #87867f;
  --f-line: rgba(20, 20, 19, 0.1); --f-danger: #b53333; --f-accent: #2f6b4f; --f-on-accent: #ffffff;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --f-bg: #30302e; --f-bg2: #262624; --f-text: #faf9f5; --f-text2: #c2c0b6; --f-text3: #9a9893;
    --f-line: rgba(250, 249, 245, 0.12); --f-danger: #e5807a; --f-accent: #7cc4a0; --f-on-accent: #10241a;
  }
}
:root[data-theme="dark"] {
  --f-bg: #30302e; --f-bg2: #262624; --f-text: #faf9f5; --f-text2: #c2c0b6; --f-text3: #9a9893;
  --f-line: rgba(250, 249, 245, 0.12); --f-danger: #e5807a; --f-accent: #7cc4a0; --f-on-accent: #10241a;
}
:root {
  --bg: var(--color-background-primary, var(--f-bg));
  --bg2: var(--color-background-secondary, var(--f-bg2));
  --text: var(--color-text-primary, var(--f-text));
  --text2: var(--color-text-secondary, var(--f-text2));
  --text3: var(--color-text-tertiary, var(--f-text3));
  --line: var(--color-border-tertiary, var(--f-line));
  --danger: var(--color-text-danger, var(--f-danger));
  --accent: var(--f-accent);
  --on-accent: var(--f-on-accent);
  --r-sm: var(--border-radius-md, 8px);
  --r-md: var(--border-radius-xl, 12px);
  --fs-caption: var(--font-text-xs-size, 12px);
  --fs-body: var(--font-text-sm-size, 14px);
  --fs-head: var(--font-heading-sm-size, 14px);
  --fs-figure: var(--font-heading-xl-size, 24px);
  --ease: cubic-bezier(0.2, 0, 0, 1);
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--text); }
body {
  font-family: var(--font-sans, system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif);
  font-size: var(--fs-body); line-height: 1.45; -webkit-text-size-adjust: 100%;
  padding: calc(16px + var(--safe-top, 0px)) calc(16px + var(--safe-right, 0px)) calc(16px + var(--safe-bottom, 0px)) calc(16px + var(--safe-left, 0px));
}
h1 { font-size: var(--fs-head); font-weight: 500; margin: 0; }
.cap { font-size: var(--fs-caption); color: var(--text3); }
.muted { color: var(--text2); }
.num { font-variant-numeric: tabular-nums; }
.figure { font-size: var(--fs-figure); font-weight: 500; line-height: 1.15; font-variant-numeric: tabular-nums; }
.figure small { font-size: var(--fs-body); font-weight: 400; color: var(--text2); margin-left: 2px; }
.row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.stack > * + * { margin-top: 16px; }
.hair { border: 0; border-top: 0.5px solid var(--line); margin: 0; }
.bar { height: 8px; border-radius: 4px; background: var(--bg2); overflow: hidden; }
.bar > i { display: block; height: 100%; border-radius: 4px; background: var(--accent); transition: transform 240ms var(--ease); transform-origin: left; }
.bar.over > i { background: var(--danger); }
.bad { color: var(--danger); }
.good { color: var(--accent); }
button {
  font: inherit; color: var(--text); background: var(--bg2); border: 0.5px solid var(--line); border-radius: var(--r-sm);
  min-height: 44px; min-width: 44px; padding: 0 16px; cursor: pointer;
  transition: background-color 120ms var(--ease), transform 120ms var(--ease);
}
button:active { transform: scale(0.97); }
button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button.primary { background: var(--accent); color: var(--on-accent); border-color: transparent; font-weight: 500; }
button:disabled { opacity: 0.5; cursor: default; }
input {
  font: inherit; color: var(--text); background: var(--bg); border: 0.5px solid var(--line); border-radius: var(--r-sm);
  min-height: 44px; padding: 0 12px; width: 100%;
}
.skel { height: 12px; border-radius: 4px; background: var(--bg2); }
.skel + .skel { margin-top: 8px; }
[hidden] { display: none !important; }
`;

// JSON-RPC 2.0 over postMessage, the MCP Apps "ui/*" protocol (spec 2026-01-26). Hosts: Claude (web, desktop,
// mobile WebView) and ChatGPT. view.onResult(structuredContent) is set by each view.
const BRIDGE = `
const view = { onResult: null, context: {} };
let rpcId = 0;
const pending = new Map();
const post = (m) => window.parent.postMessage(Object.assign({ jsonrpc: "2.0" }, m), "*");
// timeoutMs 0 waits for the host's answer however long it takes: a write may sit behind a user approval, and giving up
// early would invite a retry of a call that still succeeds (duplicate sets, PR 63 review).
function request(method, params, timeoutMs = 20000) {
  const id = ++rpcId;
  post({ id, method, params });
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    if (timeoutMs) setTimeout(() => { if (pending.delete(id)) reject(new Error("timeout")); }, timeoutMs);
  });
}
const notify = (method, params) => post({ method, params });
function applyContext(c) {
  if (!c) return;
  Object.assign(view.context, c);
  const root = document.documentElement;
  if (c.theme) root.dataset.theme = c.theme;
  const vars = c.styles && c.styles.variables;
  if (vars) for (const k in vars) if (vars[k] != null) root.style.setProperty(k, String(vars[k]));
  const fonts = c.styles && c.styles.css && c.styles.css.fonts;
  if (fonts && !document.getElementById("host-fonts")) {
    const s = document.createElement("style"); s.id = "host-fonts"; s.textContent = fonts; document.head.appendChild(s);
  }
  const a = c.safeAreaInsets;
  if (a) for (const side of ["top", "right", "bottom", "left"]) root.style.setProperty("--safe-" + side, (a[side] || 0) + "px");
}
function deliver(result) {
  if (!result || !view.onResult) return;
  if (result.isError) { // too_many_rows, rate_limited, ...: say so instead of leaving an empty card
    const skel = document.getElementById("skel"); if (skel) skel.hidden = true;
    for (const m of document.querySelectorAll("main")) m.hidden = true;
    let p = document.getElementById("tool-error");
    if (!p) { p = document.createElement("p"); p.id = "tool-error"; p.className = "muted"; document.body.appendChild(p); }
    p.textContent = "불러오지 못했어요 · " + String((result.content && result.content[0] && result.content[0].text) || "").split(":")[0];
    return;
  }
  let data = result.structuredContent;
  if (!data) { try { data = JSON.parse(result.content[0].text); } catch { data = null; } }
  view.onResult(data, result);
}
window.addEventListener("message", (e) => {
  if (e.source && e.source !== window.parent) return;
  const m = e.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.method === undefined && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    return m.error ? p.reject(new Error(m.error.message || "error")) : p.resolve(m.result);
  }
  if (m.method === "ui/notifications/tool-result") return deliver(m.params);
  if (m.method === "ui/notifications/host-context-changed") return applyContext(m.params);
  if (m.method === "ui/resource-teardown" || m.method === "ping") return post({ id: m.id, result: {} });
});
const callTool = (name, args) => request("tools/call", { name, arguments: args }, 0);
const openLink = (url) => request("ui/open-link", { url }).catch(() => {});
const tellModel = (text) => request("ui/update-model-context", { content: [{ type: "text", text }] }).catch(() => {});
new ResizeObserver(() => notify("ui/notifications/size-changed", { height: Math.ceil(document.body.getBoundingClientRect().height) }))
  .observe(document.body);
request("ui/initialize", {
  appInfo: { name: "pt-chris", version: "1.0.0" },
  appCapabilities: { availableDisplayModes: ["inline"] },
  protocolVersion: "2026-01-26",
}).then((r) => { applyContext(r && r.hostContext); notify("ui/notifications/initialized", {}); }).catch(() => {});
const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const fmt = (n, d = 0) => n == null ? "–" : Number(n).toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n, d = 1) => (n > 0 ? "+" : n < 0 ? "−" : "") + fmt(Math.abs(n), d);
const md = (iso) => Number(iso.slice(5, 7)) + "월 " + Number(iso.slice(8, 10)) + "일";
`;

// Inlined copies of the pure functions the server also uses (tested in test/ui.test.js).
const LOGIC = [movingAvg, linePath, stepValue, saveBatches, seoulToday, saySets, nearestIndex, planRows, profileGaps, profileSave, loadPos, coachPrompt, coachAskLabel, topLifts, markAllDone, stepperSet].map((f) => f.toString()).join("\n");

export const page = ({ title, css = "", body, script }) => `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<style>${CSS}${css}</style>
</head>
<body>
${body}
<script>
"use strict";
// wrangler bundles with keepNames, which wraps named arrows inside these functions in __name(fn, "name"); the bundle's
// helper is not part of the inlined source, so define a no-op one here (PR 63 review).
const __name = (f) => f;
${LOGIC}
${BRIDGE}
${script}
</script>
</body>
</html>
`;
