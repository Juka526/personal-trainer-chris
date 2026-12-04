// #62: the three MCP Apps views. Each renders the tool's structuredContent; the tools still answer in text for
// clients without UI. Inline cards: one main figure or chart, at most two actions, no nested scrolling.
import { page } from "./shell.js";
import { SET_LIMITS, MAX_SET_ENTRIES, MAX_EXERCISE_CHARS, PROFILE_LIMITS } from "../lib/validate.js";
import { GUIDE } from "./guide.js";

const SKELETON = `<div id="skel" class="stack" aria-hidden="true"><div class="skel" style="width:40%"></div><div class="skel" style="width:70%"></div><div class="skel" style="height:96px"></div></div>`;

// get_body_history -> weight trend. Values from different devices are not comparable, so the chart shows the device
// with the most weight values (a body-fat-only InBody row doesn't count) and names it when there are several.
export const weightView = () => page({
  title: "체중 추이",
  css: `
.chart { display: block; width: 100%; height: auto; overflow: visible; }
.chart .grid { stroke: var(--line); stroke-width: 0.5; }
.chart .raw { fill: none; stroke: var(--text3); stroke-width: 1; }
.chart .avg { fill: none; stroke: var(--accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.chart .dot { fill: var(--accent); }
.chart { touch-action: pan-y; cursor: crosshair; -webkit-user-select: none; user-select: none; }
.chart .cross { stroke: var(--text2); stroke-width: 0.5; }
.chart .pick { fill: var(--bg); stroke: var(--text); stroke-width: 1.5; }
.chart text { fill: var(--text3); font-size: 11px; font-variant-numeric: tabular-nums; }
`,
  body: `${SKELETON}
<main id="main" class="stack" hidden>
  <div class="row"><div id="latest" class="figure"></div><span id="change" class="cap num"></span></div>
  <svg id="chart" class="chart" viewBox="0 0 320 160" role="img"></svg>
  <div id="device" class="cap" hidden></div>
</main>
<p id="empty" class="muted" hidden>체중 기록 없음</p>`,
  script: `
// Scrub handlers are registered once and read the latest chart from here, so a re-sent tool result redraws cleanly.
let chart = null;
view.onResult = (d) => {
  $("#skel").hidden = true;
  if (!d) return;
  const counts = new Map();
  for (const r of d.rows || []) if (r.weight_kg != null) counts.set(r.device, (counts.get(r.device) || 0) + 1);
  for (const g of d.groups || []) if (g.weight_count) counts.set(g.device, (counts.get(g.device) || 0) + g.weight_count);
  const device = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const byDate = new Map();
  if (d.rows) for (const r of d.rows) if (r.weight_kg != null && r.device === device) byDate.set(r.date, r.weight_kg);
  if (d.groups) for (const g of d.groups) if (g.avg_weight_kg != null && g.device === device) byDate.set(g.period, g.avg_weight_kg);
  const pts = [...byDate].sort((a, b) => a[0].localeCompare(b[0]));
  if (!pts.length) { $("#main").hidden = true; $("#empty").hidden = false; chart = null; return; }
  $("#main").hidden = false; $("#empty").hidden = true;
  const vals = pts.map((p) => p[1]), avg = d.groups ? vals : movingAvg(pts.map((p) => p[0]), vals, 7);
  const first = pts[0], last = pts[pts.length - 1];
  const diff = Math.round((last[1] - first[1]) * 10) / 10;
  const label = (k) => d.groups ? k : md(k);
  // Like a stock chart: the header shows the latest weight, or the touched point while a finger or cursor is on the chart.
  const head = (i) => {
    $("#latest").innerHTML = "";
    if (i < 0) {
      $("#latest").append(fmt(last[1], 1), el("small", null, "kg"));
      $("#change").textContent = pts.length > 1 ? signed(diff) + "kg · " + label(first[0]) + "부터" : label(last[0]);
    } else {
      $("#latest").append(fmt(pts[i][1], 1), el("small", null, "kg"));
      const dd = Math.round((pts[i][1] - first[1]) * 10) / 10;
      $("#change").textContent = label(pts[i][0]) + (i ? " · " + signed(dd) + "kg" : "");
    }
  };
  head(-1);
  $("#device").hidden = counts.size < 2;
  $("#device").textContent = counts.size > 1 ? device || "기기 미지정" : "";
  const W = 320, H = 160, P = 12, lo = Math.floor(Math.min(...vals) - 0.5), hi = Math.ceil(Math.max(...vals) + 0.5);
  const svg = $("#chart"), ns = "http://www.w3.org/2000/svg";
  svg.replaceChildren();
  const add = (tag, attrs) => { const n = document.createElementNS(ns, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); svg.appendChild(n); return n; };
  svg.setAttribute("aria-label", "체중 " + fmt(first[1], 1) + "kg에서 " + fmt(last[1], 1) + "kg");
  for (const [v, y] of [[hi, P], [lo, H - P]]) {
    add("line", { class: "grid", x1: 0, x2: W - 36, y1: y, y2: y });
    add("text", { x: W, y: y + 4, "text-anchor": "end" }).textContent = v + "kg";
  }
  const plotW = W - 40;
  if (!d.groups) add("path", { class: "raw", d: linePath(vals, plotW, H, P, [lo, hi]) });
  add("path", { class: "avg", d: linePath(avg, plotW, H, P, [lo, hi]) });
  const yOf = (v) => P + ((hi - v) * (H - 2 * P)) / (hi - lo);
  add("circle", { class: "dot", cx: pts.length === 1 ? plotW / 2 : plotW - P, cy: yOf(avg[avg.length - 1]), r: 3 });
  const xOf = (i) => (pts.length === 1 ? plotW / 2 : P + (i * (plotW - 2 * P)) / (pts.length - 1));
  const cross = add("line", { class: "cross", y1: 0, y2: H, visibility: "hidden" });
  const pick = add("circle", { class: "pick", r: 4, visibility: "hidden" });
  chart = { pts, W, plotW, P, xOf, yOf, cross, pick, head };
};
function scrubAt(e) {
  if (!chart) return;
  const c = chart, r = $("#chart").getBoundingClientRect();
  const i = nearestIndex(((e.clientX - r.left) * c.W) / r.width, c.pts.length, c.plotW, c.P);
  for (const n of [c.cross, c.pick]) n.setAttribute("visibility", "visible");
  c.cross.setAttribute("x1", c.xOf(i)); c.cross.setAttribute("x2", c.xOf(i));
  c.pick.setAttribute("cx", c.xOf(i)); c.pick.setAttribute("cy", c.yOf(c.pts[i][1]));
  c.head(i);
}
function scrubOff() {
  if (!chart) return;
  for (const n of [chart.cross, chart.pick]) n.setAttribute("visibility", "hidden");
  chart.head(-1);
}
$("#chart").addEventListener("pointerdown", scrubAt);
$("#chart").addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || e.buttons || e.pressure) scrubAt(e); });
for (const t of ["pointerleave", "pointerup", "pointercancel"]) $("#chart").addEventListener(t, scrubOff);
`,
});

const MEAL_NAMES = { breakfast: "아침", lunch: "점심", dinner: "저녁", snack: "간식" };

// log_meal -> what was saved, today's kcal against the target, and the macros left.
export const mealView = () => page({
  title: "식사 기록",
  css: `
.items { list-style: none; margin: 0; padding: 0; }
.items li { display: flex; justify-content: space-between; gap: 12px; padding: 8px 0; }
.items li + li { border-top: 0.5px solid var(--line); }
.items .src { display: block; }
.items a { color: var(--text3); }
.macros { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.macros .bar { height: 4px; margin-top: 4px; }
`,
  body: `${SKELETON}
<main id="main" class="stack" hidden>
  <h1 id="title"></h1>
  <ul id="items" class="items"></ul>
  <hr class="hair">
  <div>
    <div class="row"><span class="num"><b id="eaten" style="font-weight:500"></b> <span id="target" class="muted"></span></span><span id="left" class="cap num"></span></div>
    <div id="kbar" class="bar" style="margin-top:8px"><i></i></div>
  </div>
  <div id="macros" class="macros"></div>
</main>`,
  script: `
const MEAL_NAMES = ${JSON.stringify(MEAL_NAMES)};
view.onResult = (d) => {
  $("#skel").hidden = true;
  if (!d || !d.saved) return;
  $("#main").hidden = false;
  // log_meal also takes past dates: name the day then, so its totals don't read as today's
  $("#title").textContent = (d.date !== seoulToday() ? md(d.date) + " " : "") + (MEAL_NAMES[d.meal_type] || "식사");
  const ul = $("#items"); ul.innerHTML = "";
  for (const it of d.saved) {
    const li = el("li"), left = el("div");
    left.append(el("span", null, it.name + " "), el("span", "cap num", fmt(it.amount, it.amount % 1 ? 1 : 0) + it.unit));
    if (it.source === "web" && it.source_url) {
      const a = el("a", "cap src", (() => { try { return new URL(it.source_url).hostname; } catch { return "출처"; } })());
      a.href = it.source_url; a.addEventListener("click", (e) => { e.preventDefault(); openLink(it.source_url); });
      left.append(a);
    }
    li.append(left, el("span", "num", fmt(it.kcal) + " kcal"));
    ul.append(li);
  }
  const eaten = d.day_total.kcal;
  $("#eaten").textContent = fmt(eaten);
  const macros = $("#macros"); macros.innerHTML = "";
  if (d.target) {
    $("#target").textContent = "/ " + fmt(d.target.kcal) + " kcal";
    const over = d.remaining.kcal < 0;
    $("#kbar").classList.toggle("over", over);
    $("#kbar i").style.transform = "scaleX(" + Math.min(1, eaten / d.target.kcal) + ")";
    $("#left").textContent = over ? fmt(-d.remaining.kcal) + " 초과" : fmt(d.remaining.kcal) + " 남음";
    $("#left").classList.toggle("bad", over);
    for (const [k, label] of [["protein_g", "단백질"], ["carbs_g", "탄수화물"], ["fat_g", "지방"]]) {
      const c = el("div"), b = el("div", "bar"), i = el("i");
      const left = d.remaining[k];
      c.append(el("div", "cap", label), el("div", "num" + (left < 0 ? " bad" : ""), left < 0 ? fmt(-left) + "g 초과" : fmt(left) + "g 남음"));
      i.style.transform = "scaleX(" + Math.min(1, d.day_total[k] / (d.target[k] || 1)) + ")";
      b.classList.toggle("over", d.day_total[k] > d.target[k]);
      b.append(i); c.append(b); macros.append(c);
    }
  } else {
    $("#kbar").hidden = true;
    $("#eaten").textContent = fmt(eaten) + " kcal";
  }
};
`,
});

// get_today -> today at a glance, and a workout mode for the gym: steppers sized for a thumb, a set counter with
// a rest timer, and one save that calls run_feature log_sets (the same path the model uses).
export const todayView = () => page({
  title: "오늘",
  css: `
.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.stats .v { font-size: var(--font-heading-md-size, 16px); font-weight: 500; }
.ex { border: 0.5px solid var(--line); border-radius: var(--r-md); padding: 12px; }
.ex + .ex { margin-top: 8px; }
.ex .name { font-weight: 500; }
.steppers { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
.stepper { display: grid; grid-template-columns: 44px 1fr 44px; align-items: center; background: var(--bg2); border-radius: var(--r-sm); }
.stepper button { background: transparent; border: 0; padding: 0; font-size: 20px; color: var(--text2); }
.stepper output { text-align: center; font-size: var(--font-heading-md-size, 16px); font-weight: 500; font-variant-numeric: tabular-nums; }
.stepper output small { font-size: var(--fs-caption); font-weight: 400; color: var(--text3); margin-left: 2px; }
.settable { width: 100%; border-collapse: collapse; margin-top: 8px; font-variant-numeric: tabular-nums; }
.settable th { white-space: nowrap; font-size: var(--fs-caption); font-weight: 400; color: var(--text3); text-align: left; padding: 0 8px 4px; }
.settable td { padding: 0 8px; height: 48px; border-top: 0.5px solid var(--line); }
.settable td.k { width: 40px; color: var(--text3); }
.settable td.prev { color: var(--text3); font-size: var(--fs-caption); }
.settable td.now { font-weight: 500; }
.settable td.ok { width: 52px; padding: 2px 0; text-align: right; }
.settable tr { cursor: pointer; }
.settable tr.sel td { background: var(--bg2); }
.settable tr.sel td:first-child { border-radius: var(--r-sm) 0 0 var(--r-sm); }
.settable tr.sel td:last-child { border-radius: 0 var(--r-sm) var(--r-sm) 0; }
.settable tr.done td.now, .settable tr.done td.k { color: var(--text2); font-weight: 400; }
.check { width: 44px; height: 44px; min-height: 44px; padding: 0; display: inline-grid; place-items: center; }
.check.on { background: var(--accent); color: var(--on-accent); border-color: transparent; }
.addset { width: 100%; margin-top: 4px; background: transparent; border: 0; color: var(--text2); }
.timer { font-variant-numeric: tabular-nums; color: var(--text2); text-align: center; }
.timer b { font-size: var(--fs-figure); font-weight: 500; color: var(--text); display: block; }
.actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.add { display: grid; grid-template-columns: 1fr auto; gap: 8px; }
.add button { font-size: 20px; color: var(--text2); padding: 0; }
`,
  body: `${SKELETON}
<main id="summary" class="stack" hidden>
  <h1 id="day"></h1>
  <div class="stats">
    <div><div id="klabel" class="cap">남은 kcal</div><div id="kcal" class="v num"></div></div>
    <div><div class="cap">걸음</div><div id="steps" class="v num"></div></div>
    <div><div class="cap">체중</div><div id="weight" class="v num"></div><div id="wchange" class="cap num"></div></div>
  </div>
  <div id="kbar" class="bar"><i></i></div>
  <button id="start" class="primary" style="width:100%">운동 시작</button>
</main>
<main id="workout" class="stack" hidden>
  <div id="timer" class="timer" hidden><b id="rest">1:30</b></div>
  <div id="list"></div>
  <form id="addform" class="add"><input id="newname" placeholder="종목 추가" maxlength="${MAX_EXERCISE_CHARS}" autocomplete="off" aria-label="종목 이름"><button aria-label="종목 추가">+</button></form>
  <div class="actions"><button id="back">요약</button><button id="save" class="primary">저장</button></div>
  <p id="status" class="cap" role="status" style="margin-bottom:0"></p>
</main>`,
  script: `
const REST_SEC = 90;
const LIMITS = ${JSON.stringify({ ...SET_LIMITS, entries: MAX_SET_ENTRIES })};
let rows = [], basis = null, restEnd = 0, timerId = 0, saving = false;
// The in-progress workout survives a reload of the card (storage may be blocked in the sandbox). One fixed key, so a
// workout that crosses midnight is not lost; the value remembers which last_sets it started from.
const store = {
  key: "pt-chris-workout",
  load() { try { return JSON.parse(localStorage.getItem(this.key)); } catch { return null; } },
  save() { try { localStorage.setItem(this.key, JSON.stringify({ basis, rows })); } catch {} },
  clear() { try { localStorage.removeItem(this.key); } catch {} },
};
view.onResult = (d) => {
  $("#skel").hidden = true;
  if (!d || !d.date) return;
  const dt = new Date(d.date + "T00:00:00Z");
  $("#day").textContent = md(d.date) + " " + "일월화수목금토"[dt.getUTCDay()] + "요일";
  const m = d.meals || {};
  if (m.remaining) {
    const over = m.remaining.kcal < 0;
    $("#kcal").textContent = over ? fmt(-m.remaining.kcal) + " 초과" : fmt(m.remaining.kcal);
    $("#kcal").classList.toggle("bad", over);
    $("#kbar").classList.toggle("over", over);
    $("#kbar i").style.transform = "scaleX(" + Math.min(1, m.total.kcal / m.target.kcal) + ")";
  } else { $("#kcal").textContent = fmt(m.total && m.total.kcal); $("#klabel").textContent = "먹은 kcal"; $("#kbar").hidden = true; }
  $("#steps").textContent = fmt(d.steps);
  const w = d.weight || {};
  $("#weight").textContent = w.latest ? fmt(w.latest.weight_kg, 1) + "kg" : "–";
  $("#wchange").textContent = w.change_kg != null ? signed(w.change_kg) : "";
  // Resume a workout in progress (a set checked) or edits made on a card built from the same last session; a newer
  // session in last_sets starts a fresh table.
  basis = (d.last_sets && d.last_sets.date) || null;
  const saved = store.load();
  const ok = saved && Array.isArray(saved.rows) && saved.rows.every((r) => Array.isArray(r.sets));
  const resume = ok && (saved.basis === basis || saved.rows.some((r) => r.sets.some((x) => x.done)));
  rows = resume ? saved.rows : planRows(d.last_sets && d.last_sets.entries);
  show(rows.some((r) => r.sets.some((x) => x.done)) ? "workout" : "summary");
};
function show(which) {
  $("#summary").hidden = which !== "summary";
  $("#workout").hidden = which !== "workout";
  if (which === "workout") renderList();
}
function stepper(label, value, unit, onStep, step) {
  const s = el("div", "stepper"), minus = el("button", null, "−"), plus = el("button", null, "+"), out = el("output");
  minus.type = plus.type = "button";
  minus.setAttribute("aria-label", label + " " + step + unit + " 줄이기");
  plus.setAttribute("aria-label", label + " " + step + unit + " 늘리기");
  out.append(String(value), el("small", null, unit));
  minus.onclick = () => onStep(-step); plus.onclick = () => onStep(step);
  s.append(minus, out, plus);
  return s;
}
const CHECK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const kg = (w) => (w ? fmt(w, w % 1 ? 1 : 0) + "kg" : "맨몸");
// The set table: one row per set, each with its own weight and reps. The steppers edit the selected row (the first
// set not yet done, or the row tapped); the check marks a set done, starts the rest timer and moves to the next set.
const selOf = (r) => (r.sel != null && r.sets[r.sel] ? r.sel : Math.max(0, r.sets.findIndex((x) => !x.done)));
function renderList() {
  const list = $("#list"); list.innerHTML = "";
  rows.forEach((r) => {
    const card = el("div", "ex"), sel = selOf(r), cur = r.sets[sel];
    card.append(el("div", "name", r.exercise));
    if (cur) {
      const st = el("div", "steppers");
      st.append(
        stepper("무게", cur.weight_kg ? fmt(cur.weight_kg, cur.weight_kg % 1 ? 1 : 0) : "맨몸", cur.weight_kg ? "kg" : "", (dv) => edit(cur, "weight_kg", stepValue(cur.weight_kg, dv, { min: LIMITS.weight_kg[0], max: LIMITS.weight_kg[1] })), 2.5),
        stepper("횟수", cur.reps, "회", (dv) => edit(cur, "reps", stepValue(cur.reps, dv, { min: LIMITS.reps[0], max: LIMITS.reps[1] })), 1));
      card.append(st);
    }
    const t = el("table", "settable"), head = el("tr");
    for (const h of ["세트", "지난번", "이번", ""]) head.append(el("th", null, h));
    t.append(head);
    r.sets.forEach((x, k) => {
      const tr = el("tr", (k === sel ? "sel " : "") + (x.done ? "done" : ""));
      const ok = el("button", "check" + (x.done ? " on" : ""));
      ok.type = "button"; ok.innerHTML = CHECK;
      ok.setAttribute("aria-label", (k + 1) + "세트 " + (x.done ? "완료 취소" : "완료"));
      ok.setAttribute("aria-pressed", String(x.done));
      ok.onclick = (e) => {
        e.stopPropagation();
        x.done = !x.done;
        if (x.done) { const next = r.sets.findIndex((y, j) => j > k && !y.done); r.sel = next < 0 ? k : next; startRest(); }
        commit();
      };
      const td = el("td", "ok"); td.append(ok);
      tr.append(el("td", "k", String(k + 1)), el("td", "prev", x.prev ? kg(x.prev.weight_kg) + " × " + x.prev.reps : "–"),
        el("td", "now", kg(x.weight_kg) + " × " + x.reps), td);
      tr.onclick = () => { r.sel = k; renderList(); };
      t.append(tr);
    });
    const add = el("button", "addset", "+ 세트 추가");
    add.type = "button";
    add.onclick = () => { const last = r.sets[r.sets.length - 1] || { weight_kg: 20, reps: 10 }; r.sets.push({ weight_kg: last.weight_kg, reps: last.reps, prev: null, done: false }); r.sel = r.sets.length - 1; commit(); };
    card.append(t, add);
    list.append(card);
  });
  $("#save").disabled = saving || !rows.some((r) => r.sets.some((x) => x.done));
}
function edit(set, k, v) { set[k] = v; commit(); }
function commit() { store.save(); renderList(); }
function startRest() {
  restEnd = Date.now() + REST_SEC * 1000;
  $("#timer").hidden = false;
  clearInterval(timerId);
  const tick = () => {
    const s = Math.max(0, Math.round((restEnd - Date.now()) / 1000));
    $("#rest").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
    if (!s) { clearInterval(timerId); $("#timer").hidden = true; }
  };
  tick(); timerId = setInterval(tick, 250);
}
$("#start").onclick = () => show("workout");
$("#back").onclick = () => show("summary");
$("#addform").onsubmit = (e) => {
  e.preventDefault();
  const name = $("#newname").value.trim();
  if (!name) return;
  rows.push({ exercise: name, sets: [{ weight_kg: 20, reps: 10, prev: null, done: false }] });
  $("#newname").value = "";
  store.save(); renderList();
};
// Saves with today's Korean date at the moment of saving (an old card in the chat history must not write to its own
// day), in batches log_sets accepts. Each saved batch's sets are unchecked right away, so a failure later never
// resends them; the card reports failure only when the host answers with an error.
$("#save").onclick = async () => {
  if (saving) return;
  const batches = saveBatches(seoulToday(), rows, LIMITS.entries, LIMITS.sets[1]);
  if (!batches.length) return;
  saving = true;
  $("#save").disabled = true;
  $("#status").textContent = "저장 중";
  // No timeout on the call (a retry could duplicate sets); after a while, say where to look instead.
  const slow = setTimeout(() => { $("#status").textContent = "응답을 기다리는 중 · 채팅에서 결과를 확인하세요"; }, 30000);
  const said = [];
  try {
    for (const b of batches) {
      const r = await callTool("run_feature", { name: "log_sets", arguments: b.args });
      if (!r || r.isError) throw new Error((r && r.content && r.content[0] && r.content[0].text) || "error");
      for (const [ri, si] of b.sets) rows[ri].sets[si].done = false;
      store.save();
      said.push((r.structuredContent && r.structuredContent.say) || saySets(b.args.entries));
    }
    $("#status").textContent = "저장됨";
    if (!rows.some((r) => r.sets.some((x) => x.done))) store.clear();
  } catch (e) {
    $("#status").textContent = "저장 실패. 남은 세트는 다시 저장할 수 있어요";
  }
  clearTimeout(slow);
  saving = false;
  if (said.length) tellModel("사용자가 운동 카드에서 근력 세트를 저장함: " + said.join(" "));
  renderList();
};
`,
});

// #73: get_profile -> what is saved as a summary, only the empty fields open for input, then the daily target.
// Saves through set_profile (and log_body_measurement when there is no weight yet), then reloads get_profile.
const ACTIVITY_NAMES = [["sedentary", "적음", "앉아서 일하고 운동은 거의 안 함"], ["light", "가벼움", "주 1–3회 운동"],
  ["moderate", "보통", "주 3–5회 운동"], ["high", "많음", "주 6–7회 운동"], ["athlete", "선수", "하루 2회 또는 운동이 직업"]];
const GOAL_NAMES = [["cut", "감량"], ["maintain", "유지"], ["bulk", "증량"]];
export const profileView = () => page({
  title: "프로필",
  css: `
.rows > div { display: flex; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 0.5px solid var(--line); }
.label { font-size: var(--fs-caption); color: var(--text2); margin-bottom: 6px; }
.seg { display: grid; gap: 4px; padding: 4px; background: var(--bg2); border-radius: var(--r-sm); }
.seg button { background: transparent; border: 0; min-height: 40px; min-width: 0; padding: 0 4px; color: var(--text2); }
.seg button[aria-pressed="true"] { background: var(--bg); color: var(--text); font-weight: 500; box-shadow: 0 0 0 0.5px var(--line); }
.field { position: relative; }
.field input { padding-right: 44px; font-variant-numeric: tabular-nums; }
.field span { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); color: var(--text3); font-size: var(--fs-caption); pointer-events: none; }
.field input[aria-invalid="true"] { border-color: var(--danger); }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.target { background: var(--bg2); border-radius: var(--r-sm); padding: 12px 14px; }
.macros { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 8px; }
.link { background: transparent; border: 0; min-height: 32px; padding: 0; color: var(--text2); font-size: var(--fs-caption); }
#save { width: 100%; }
.foldline .cap { white-space: nowrap; }
#fold[hidden] + #full { margin-top: 0; }
.foldline { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; text-align: left; background: transparent; border: 0; padding: 0; min-height: 44px; }
`,
  body: `${SKELETON}
<main id="main" class="stack" hidden>
  <button id="fold" class="foldline" aria-expanded="false" hidden><span id="foldtext" class="num"></span><span class="cap">펼치기</span></button>
  <div id="full" class="stack">
  <div class="row"><h1>프로필</h1><span id="left" class="cap num"></span><button id="edit" class="link" hidden>수정</button></div>
  <div id="rows" class="rows"></div>
  <div id="form" class="stack"></div>
  <div id="target" class="target"></div>
  <button id="save" class="primary" disabled>저장</button>
  <p id="status" class="cap" hidden></p>
  </div>
</main>`,
  script: `
const LIMITS = ${JSON.stringify(PROFILE_LIMITS)};
const ACTIVITY = ${JSON.stringify(ACTIVITY_NAMES)};
const GOAL = ${JSON.stringify(GOAL_NAMES)};
const YEAR = Number(seoulToday().slice(0, 4));
let saved = null, open = [], form = {}, saving = false, expanded = false;
const name = (list, v) => (list.find((x) => x[0] === v) || [])[1];
const SUMMARY = {
  sex: (p) => (p.sex === "male" ? "남성" : "여성"),
  birth_year: (p) => (p.age != null ? p.age + "세 · " : "") + p.birth_year + "년생",
  height_cm: (p) => fmt(p.height_cm, p.height_cm % 1 ? 1 : 0) + "cm",
  weight_kg: (p) => fmt(p.weight_kg, 1) + "kg" + (p.weight_date ? " · " + md(p.weight_date) : ""),
  activity: (p) => name(ACTIVITY, p.activity),
  goal: (p) => name(GOAL, p.goal),
};
const LABEL = { sex: "성별", birth_year: "나이", height_cm: "키", weight_kg: "체중", activity: "활동량", goal: "목표" };

view.onResult = (d) => { $("#skel").hidden = true; if (d && "missing" in d) render(d, profileGaps(d)); };

function render(d, fields) {
  saved = d; open = fields; form = {};
  for (const k of open) form[k] = d[k] == null ? "" : String(d[k]);
  $("#main").hidden = false;
  const gaps = profileGaps(d).length;
  // #78: the card opens every conversation, so a complete profile is one line until tapped
  const folded = !gaps && !open.length && !expanded;
  $("#fold").hidden = !folded; $("#full").hidden = folded;
  $("#fold").setAttribute("aria-expanded", String(!folded));
  $("#foldtext").textContent = [SUMMARY.sex(d), d.age + "세", SUMMARY.height_cm(d), fmt(d.weight_kg, 1) + "kg"]
    .concat(d.target ? ["하루 " + fmt(d.target.kcal) + "kcal"] : []).join(" · ");
  $("#left").textContent = gaps ? gaps + "개 남음" : "";
  $("#edit").hidden = gaps > 0 || open.length > 0;
  const rows = $("#rows"); rows.replaceChildren();
  for (const k of Object.keys(SUMMARY)) {
    if (open.includes(k) || d[k] == null) continue;
    const r = el("div"); r.append(el("span", "muted", LABEL[k]), el("span", "num", SUMMARY[k](d))); rows.append(r);
  }
  rows.hidden = !rows.children.length;
  const f = $("#form"); f.replaceChildren();
  if (open.includes("sex")) f.append(block("성별", seg("sex", [["male", "남성"], ["female", "여성"]])));
  const nums = [["birth_year", "출생연도", "년", "numeric", String(YEAR - 30)], ["height_cm", "키", "cm", "decimal", "170"], ["weight_kg", "체중", "kg", "decimal", "70.0"]]
    .filter(([k]) => open.includes(k));
  for (let i = 0; i < nums.length; i += 2) {
    const pair = nums.slice(i, i + 2).map((a) => block(a[1], field(...a)));
    if (pair.length === 2) { const t = el("div", "two"); t.append(...pair); f.append(t); } else f.append(pair[0]);
  }
  if (open.includes("activity")) {
    const b = block("활동량", seg("activity", ACTIVITY));
    const hint = el("div", "cap"); hint.id = "act-hint"; hint.style.marginTop = "6px"; b.append(hint); f.append(b);
  }
  if (open.includes("goal")) f.append(block("목표", seg("goal", GOAL)));
  f.hidden = !open.length;
  $("#save").hidden = !open.length;
  renderTarget(d);
  update();
}

function block(label, node) { const b = el("div"); b.append(el("div", "label", label), node); return b; }
function seg(key, opts) {
  const s = el("div", "seg"); s.style.gridTemplateColumns = "repeat(" + opts.length + ", 1fr)";
  for (const [v, text] of opts) {
    const b = el("button", null, text); b.dataset.v = v;
    b.addEventListener("click", () => { form[key] = v; update(); });
    s.append(b);
  }
  s.dataset.key = key;
  return s;
}
function field(key, _label, unit, mode, placeholder) {
  const w = el("div", "field"), i = el("input");
  i.inputMode = mode; i.placeholder = placeholder; i.value = form[key]; i.dataset.key = key; i.autocomplete = "off";
  i.addEventListener("input", () => { form[key] = i.value.trim(); update(); });
  w.append(i, el("span", null, unit));
  return w;
}

function update() {
  for (const s of document.querySelectorAll(".seg")) for (const b of s.children) b.setAttribute("aria-pressed", String(form[s.dataset.key] === b.dataset.v));
  const hint = $("#act-hint"); if (hint) hint.textContent = (ACTIVITY.find((x) => x[0] === form.activity) || [])[2] || "";
  const r = profileSave(saved, form, YEAR, LIMITS);
  for (const i of document.querySelectorAll(".field input")) i.setAttribute("aria-invalid", String(!r.ok && r.error === i.dataset.key));
  const changes = r.ok && (Object.keys(r.profile).length || r.weight_kg !== null);
  $("#save").disabled = saving || !changes;
}

function renderTarget(d) {
  const t = $("#target"); t.replaceChildren();
  if (!d.target) { t.append(el("span", "muted", "다 채우면 하루 목표 칼로리를 계산해요.")); return; }
  const head = el("div", "row"); head.append(el("span", "muted", "하루 목표"), el("span", "cap", "추정치"));
  const fig = el("div", "figure", fmt(d.target.kcal)); fig.append(el("small", null, "kcal"));
  const m = el("div", "macros num");
  for (const [k, label] of [["protein_g", "단백질"], ["carbs_g", "탄수화물"], ["fat_g", "지방"]]) {
    const c = el("div"); c.append(el("div", "cap", label), el("div", null, fmt(d.target[k]) + "g")); m.append(c);
  }
  t.append(head, fig, m);
}

$("#fold").addEventListener("click", () => { expanded = true; render(saved, []); });
$("#edit").addEventListener("click", () => render(saved, ["sex", "birth_year", "height_cm", "activity", "goal"]));

$("#save").addEventListener("click", async () => {
  if (saving) return;
  const r = profileSave(saved, form, YEAR, LIMITS);
  if (!r.ok) return;
  saving = true; update();
  const status = $("#status"); status.hidden = false; status.classList.remove("bad"); status.textContent = "저장 중";
  const fail = (res) => { throw new Error(String((res && res.content && res.content[0] && res.content[0].text) || "error").split(":")[0]); };
  try {
    if (Object.keys(r.profile).length) { const a = await callTool("set_profile", r.profile); if (!a || a.isError) fail(a); }
    if (r.weight_kg !== null) { const b = await callTool("log_body_measurement", { date: seoulToday(), weight_kg: r.weight_kg }); if (!b || b.isError) fail(b); }
    const g = await callTool("get_profile", {});
    const next = g && (g.structuredContent || JSON.parse(g.content[0].text));
    saving = false; expanded = true; // keep the result and target in view right after a save
    render(next, profileGaps(next));
    status.hidden = false; status.textContent = "저장됨";
    tellModel("사용자가 프로필 카드에서 저장함: " + JSON.stringify({ ...r.profile, ...(r.weight_kg !== null ? { weight_kg: r.weight_kg } : {}) }) + (next.target ? ", 하루 목표 " + next.target.kcal + "kcal" : ""));
  } catch (e) {
    saving = false; update();
    status.classList.add("bad"); status.textContent = "저장하지 못했어요 · " + e.message;
  }
});
`,
});

// #81: list_features -> guidebook. Static content (guide.js), so it does not wait for the tool result. "써보기" sends
// the example sentence to the chat as the user (ui/message); the model then calls the tool. If the host refuses,
// the sentence is shown to type instead.
export const guideView = () => page({
  title: "pt-chris 가이드",
  css: `
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chips button { min-height: 36px; min-width: 0; padding: 0 12px; border-radius: 18px; color: var(--text2); }
.chips button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); border-color: transparent; }
.item { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 0.5px solid var(--line); }
.item:last-child { border-bottom: 0; }
.item > div { flex: 1; min-width: 0; }
.item .what { margin-top: 2px; }
.item .ex { margin-top: 4px; }
.item button { flex: none; padding: 0 14px; }
`,
  body: `<main class="stack">
  <div><h1>pt-chris로 할 수 있는 것</h1><p class="cap" style="margin:4px 0 0">써보기를 누르면 예시 문장을 채팅으로 보내요.</p></div>
  <div id="chips" class="chips" role="group" aria-label="묶음"></div>
  <div id="list"></div>
  <p id="status" class="cap" hidden></p>
</main>`,
  script: `
const GUIDE = ${JSON.stringify(GUIDE.map(({ group, items }) => ({ group, items: items.map(({ title, what, try: t }) => ({ title, what, try: t })) })))};
let current = 0;
view.onResult = () => {}; // static: the tool result only triggers the card

function renderChips() {
  const c = $("#chips"); c.replaceChildren();
  GUIDE.forEach((g, i) => {
    const b = el("button", null, g.group); b.setAttribute("aria-pressed", String(i === current));
    b.addEventListener("click", () => { current = i; renderChips(); renderList(); });
    c.append(b);
  });
}
function renderList() {
  const list = $("#list"); list.replaceChildren();
  for (const it of GUIDE[current].items) {
    const row = el("div", "item"), text = el("div");
    text.append(el("div", null, it.title), el("div", "what muted", it.what));
    if (it.try) text.append(el("div", "ex cap", "“" + it.try + "”"));
    row.append(text);
    if (it.try) {
      const b = el("button", null, "써보기"); b.setAttribute("aria-label", it.title + " 써보기");
      b.addEventListener("click", () => send(it.try, b));
      row.append(b);
    }
    list.append(row);
  }
}
async function send(text, b) {
  const status = $("#status");
  b.disabled = true;
  try {
    const r = await request("ui/message", { role: "user", content: [{ type: "text", text }] });
    if (r && r.isError) throw new Error("rejected");
    status.hidden = false; status.textContent = "보냈어요 · “" + text + "”";
  } catch {
    status.hidden = false; status.textContent = "채팅에 이렇게 입력해 보세요 · “" + text + "”";
  } finally { b.disabled = false; }
}
renderChips(); renderList();
`,
});
