// #62: the three MCP Apps views. Each renders the tool's structuredContent; the tools still answer in text for
// clients without UI. Inline cards: one main figure or chart, at most two actions, no nested scrolling.
import { page } from "./shell.js";
import { SET_LIMITS, MAX_SET_ENTRIES, MAX_EXERCISE_CHARS, PROFILE_LIMITS } from "../lib/validate.js";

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
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.chips button { min-height: 36px; padding: 0 14px; border-radius: 999px; }
.chips button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); border-color: transparent; }
.chips button:disabled { opacity: 0.5; }
.linkbtn { background: transparent; border: 0; padding: 0; min-height: 0; color: var(--accent); font-size: inherit; }
#alldone { width: 100%; }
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
  <section id="routine" hidden>
    <div class="cap">셀프 트레이너 · <span id="rname"></span></div>
    <div id="days" class="chips" role="group" aria-label="루틴 날짜"></div>
    <p id="rnote" class="cap" style="margin:8px 0 0"></p>
  </section>
  <p id="rhint" class="cap" hidden style="margin:0">루틴을 저장하면 다음 차례가 지난번 기록으로 채워져요. <button id="rsave" class="linkbtn">내 루틴 저장하기</button> <span id="rmsg" role="status"></span></p>
  <button id="start" class="primary" style="width:100%">운동 시작</button>
</main>
<main id="workout" class="stack" hidden>
  <div id="timer" class="timer" hidden><b id="rest">1:30</b></div>
  <div id="list"></div>
  <button id="alldone">전부 완료</button>
  <form id="addform" class="add"><input id="newname" placeholder="종목 추가" maxlength="${MAX_EXERCISE_CHARS}" autocomplete="off" aria-label="종목 이름"><button aria-label="종목 추가">+</button></form>
  <div class="actions"><button id="back">요약</button><button id="save" class="primary">저장</button></div>
  <p id="status" class="cap" role="status" style="margin-bottom:0"></p>
</main>`,
  script: `
const REST_SEC = 90;
const LIMITS = ${JSON.stringify({ ...SET_LIMITS, entries: MAX_SET_ENTRIES })};
let rows = [], basis = null, restEnd = 0, timerId = 0, saving = false;
// #98 self-trainer: the saved routine and the day the table was built from (-1 = no routine, last session instead).
// tagged: saves carry {routine id, day} only when the table really was built for this routine's day; dirty: any edit.
let routine = null, day = -1, lastEntries = null, tagged = false, dirty = false, lastD = null;
const ROUTINE_PROMPT = "내 운동 루틴 저장하고 싶어";
// The in-progress workout survives a reload of the card (storage may be blocked in the sandbox). One fixed key, so a
// workout that crosses midnight is not lost; the value remembers which last_sets it started from.
const store = {
  key: "pt-chris-workout",
  load() { try { return JSON.parse(localStorage.getItem(this.key)); } catch { return null; } },
  save() { try { localStorage.setItem(this.key, JSON.stringify({ basis, rows, day, dirty, routineId: routine ? routine.id : null })); } catch {} },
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
  // With a routine (#98) the table starts from the day that is up, prefilled from last time.
  routine = d.routine && Array.isArray(d.routine.days) && d.routine.days.length ? d.routine : null;
  lastEntries = d.last_sets && d.last_sets.entries;
  lastD = d;
  day = routine ? routine.today.index : -1;
  basis = basisOf(day);
  const saved = store.load();
  const ok = saved && Array.isArray(saved.rows) && saved.rows.every((r) => Array.isArray(r.sets));
  // a table built for another chip of this routine is compared against that chip's basis, so its edits come back
  const savedDay = ok && routine && saved.routineId === routine.id && Number.isInteger(saved.day) && routine.days[saved.day] ? saved.day : null;
  const resume = ok && (saved.basis === (savedDay !== null ? basisOf(savedDay) : basis) || saved.rows.some((r) => r.sets.some((x) => x.done)));
  // A resumed table keeps its routine tag only when it was built for this same routine (id) and a valid day.
  tagged = !!routine;
  if (resume) {
    tagged = !!routine && saved.routineId === routine.id && Number.isInteger(saved.day) && !!routine.days[saved.day];
    if (tagged) { day = saved.day; basis = basisOf(day); }
    dirty = !!saved.dirty;
  } else dirty = false;
  rows = resume ? saved.rows : freshRows();
  renderRoutine();
  show(rows.some((r) => r.sets.some((x) => x.done)) ? "workout" : "summary");
};
function basisOf(i) {
  return routine ? "routine:" + routine.id + ":" + i + ":" + (routine.today.last_date || "") : (lastD && lastD.last_sets && lastD.last_sets.date) || null;
}
const freshRows = () => planRows(routine ? routine.days[day].entries : lastEntries);
const anyDone = () => rows.some((r) => r.sets.some((x) => x.done));
// Chips lock once the table holds anything of the user's: a checked or saved set, or any edit.
// Only what happened on this card locks: a check, an edit, or a set this card saved (local), not rows the server
// prefilled as saved today (e.g. one lift logged in chat).
const locked = () => dirty || rows.some((r) => r.sets.some((x) => x.done || x.local)) || (routine && !tagged);
// Day chips: the day that is up is preselected; another chip rebuilds the table, but not once the table is locked().
function renderRoutine() {
  $("#routine").hidden = !routine;
  $("#rhint").hidden = !!routine;
  if (!routine) { $("#start").textContent = "운동 시작"; return; }
  $("#rname").textContent = routine.name || "내 루틴";
  const box = $("#days"); box.replaceChildren();
  routine.days.forEach((x, i) => {
    const b = el("button", null, x.name);
    b.type = "button";
    b.setAttribute("aria-pressed", String(i === day));
    b.disabled = locked() && i !== day;
    b.onclick = () => { if (locked() || i === day) return; day = i; basis = basisOf(i); rows = freshRows(); store.clear(); renderRoutine(); }; // just looking: nothing to keep
    box.append(b);
  });
  const t = routine.today;
  $("#rnote").textContent = day !== t.index ? "고른 날로 바꿨어요" : t.uncertain ? "지난번에 어느 날을 했는지 확실하지 않아요 · 오늘 할 날을 확인해 주세요"
    : t.done_today ? "오늘 기록이 있는 루틴이에요" : "다음 차례예요 · 지난번 기록으로 채웠어요";
  $("#start").textContent = routine.days[day].name + " 시작";
}
$("#rsave").onclick = async () => {
  $("#rsave").disabled = true;
  try {
    const r = await request("ui/message", { role: "user", content: [{ type: "text", text: ROUTINE_PROMPT }] }, 0);
    if (r && r.isError) throw new Error("refused");
    $("#rmsg").textContent = "채팅에서 루틴을 알려 주세요.";
  } catch { $("#rmsg").textContent = "채팅창에 '" + ROUTINE_PROMPT + "'라고 입력해 주세요."; $("#rsave").disabled = false; }
};
function show(which) {
  $("#summary").hidden = which !== "summary";
  $("#workout").hidden = which !== "workout";
  if (which === "workout") renderList();
}
function stepper(label, value, unit, onStep, step, off) {
  const s = el("div", "stepper"), minus = el("button", null, "−"), plus = el("button", null, "+"), out = el("output");
  minus.type = plus.type = "button";
  minus.disabled = plus.disabled = !!off;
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
// Saved sets are read-only (to fix one: delete_sets in chat, then log again), so they are never selected; -1 = none.
const selOf = (r) => stepperSet(r.sets, r.sel);
function renderList() {
  const list = $("#list"); list.innerHTML = "";
  rows.forEach((r) => {
    const card = el("div", "ex"), sel = selOf(r), cur = r.sets[sel];
    card.append(el("div", "name", r.exercise));
    if (cur) {
      const st = el("div", "steppers");
      st.append(
        stepper("무게", cur.weight_kg ? fmt(cur.weight_kg, cur.weight_kg % 1 ? 1 : 0) : "맨몸", cur.weight_kg ? "kg" : "", (dv) => edit(cur, "weight_kg", stepValue(cur.weight_kg, dv, { min: LIMITS.weight_kg[0], max: LIMITS.weight_kg[1] })), 2.5, saving),
        stepper("횟수", cur.reps, "회", (dv) => edit(cur, "reps", stepValue(cur.reps, dv, { min: LIMITS.reps[0], max: LIMITS.reps[1] })), 1, saving));
      card.append(st);
    }
    const t = el("table", "settable"), head = el("tr");
    for (const h of ["세트", "지난번", "이번", ""]) head.append(el("th", null, h));
    t.append(head);
    r.sets.forEach((x, k) => {
      // saved: already stored by an earlier save; shown done, never sent again
      const tr = el("tr", (k === sel ? "sel " : "") + (x.done || x.saved ? "done" : ""));
      const ok = el("button", "check" + (x.done || x.saved ? " on" : ""));
      ok.type = "button"; ok.innerHTML = CHECK;
      ok.disabled = !!x.saved || saving; // while saving the rows must stay as sent
      ok.setAttribute("aria-label", (k + 1) + "세트 " + (x.saved ? "저장됨" : x.done ? "완료 취소" : "완료"));
      ok.setAttribute("aria-pressed", String(x.done || !!x.saved));
      ok.onclick = (e) => {
        e.stopPropagation();
        if (saving) return; // the rows being sent must stay as sent until the answer
        x.done = !x.done;
        if (x.done) { const next = r.sets.findIndex((y, j) => j > k && !y.done && !y.saved); r.sel = next < 0 ? k : next; startRest(); }
        commit();
      };
      const td = el("td", "ok"); td.append(ok);
      tr.append(el("td", "k", String(k + 1)), el("td", "prev", x.prev ? kg(x.prev.weight_kg) + " × " + x.prev.reps : "–"),
        el("td", "now", kg(x.weight_kg) + " × " + x.reps), td);
      tr.onclick = () => {
        if (x.saved) { $("#status").textContent = "저장된 세트는 여기서 고칠 수 없어요. 채팅에서 지우고 다시 기록해 주세요."; return; }
        r.sel = k; renderList();
      };
      t.append(tr);
    });
    const add = el("button", "addset", "+ 세트 추가");
    add.type = "button";
    add.disabled = saving;
    add.onclick = () => { if (saving) return; const last = r.sets[r.sets.length - 1] || { weight_kg: 20, reps: 10 }; r.sets.push({ weight_kg: last.weight_kg, reps: last.reps, prev: null, done: false }); r.sel = r.sets.length - 1; dirty = true; commit(); };
    card.append(t, add);
    list.append(card);
  });
  $("#save").disabled = saving || !rows.some((r) => r.sets.some((x) => x.done));
  $("#alldone").disabled = $("#addform button").disabled = saving;
}
function edit(set, k, v) { if (saving || set.saved) return; set[k] = v; dirty = true; commit(); }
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
$("#back").onclick = () => { renderRoutine(); show("summary"); };
$("#alldone").onclick = () => { if (saving) return; markAllDone(rows); commit(); };
$("#addform").onsubmit = (e) => {
  e.preventDefault();
  if (saving) return; // keep the typed name; it can be added after the save
  const name = $("#newname").value.trim();
  if (!name) return;
  rows.push({ exercise: name, sets: [{ weight_kg: 20, reps: 10, prev: null, done: false }] });
  dirty = true;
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
  // #98: the routine day this table follows, so the next day is known even when days share exercises
  if (tagged) for (const b of batches) b.args.routine = { id: routine.id, day };
  saving = true;
  renderList();
  $("#status").textContent = "저장 중 · 저장이 끝날 때까지 세트는 고칠 수 없어요";
  // No timeout on the call (a retry could duplicate sets); after a while, say where to look instead.
  const slow = setTimeout(() => { $("#status").textContent = "응답을 기다리는 중 · 채팅에서 결과를 확인하세요. 저장이 끝날 때까지 세트는 고칠 수 없어요"; }, 30000);
  const said = [];
  try {
    for (const b of batches) {
      const r = await callTool("run_feature", { name: "log_sets", arguments: b.args });
      if (!r || r.isError) throw new Error((r && r.content && r.content[0] && r.content[0].text) || "error");
      for (const [ri, si] of b.sets) { const x = rows[ri].sets[si]; x.done = false; x.saved = true; x.local = true; }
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

// #80: list_features -> a guide to what pt-chris does, grouped like a user thinks about it. "써보기" sends the
// example sentence to the chat with ui/message; a host that refuses gets the sentence shown to type in.
export const guideView = () => page({
  title: "pt-chris 가이드",
  css: `
.sec + .sec { margin-top: 20px; }
.sec h2 { font-size: var(--fs-caption); font-weight: 500; color: var(--text2); margin: 0 0 4px; }
.item { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 0.5px solid var(--line); }
.item .txt { flex: 1; min-width: 0; }
.item .t { font-weight: 500; }
.item .s { font-size: var(--fs-caption); color: var(--text2); margin-top: 2px; }
.item .p { font-size: var(--fs-caption); color: var(--text3); margin-top: 4px; }
.item button { flex: none; min-height: 36px; padding: 0 12px; font-size: var(--fs-caption); }
.item button.sent { background: transparent; color: var(--text3); }
`,
  body: `${SKELETON}
<main id="main" hidden>
  <div class="row" style="margin-bottom:12px"><h1>할 수 있는 것</h1><span class="cap">써보기를 누르면 채팅에 보내요</span></div>
  <div id="list"></div>
</main>`,
  script: `
view.onResult = (d) => {
  $("#skel").hidden = true;
  if (!d || !Array.isArray(d.guide)) return;
  $("#main").hidden = false;
  const list = $("#list"); list.replaceChildren();
  for (const sec of d.guide) {
    const s = el("section", "sec"); s.append(el("h2", null, sec.title));
    for (const item of sec.items) {
      const row = el("div", "item"), txt = el("div", "txt");
      txt.append(el("div", "t", item.title), el("div", "s", item.summary));
      row.append(txt); s.append(row);
      if (!item.prompt) continue; // info only (link_health)
      const b = el("button", null, "써보기"), ex = el("div", "p", "“" + item.prompt + "”");
      txt.append(ex);
      b.setAttribute("aria-label", item.title + " 써보기: " + item.prompt);
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          // content is ContentBlock[] in the ext-apps schema (the spec page's example shows one object)
          // no timeout: the host may ask the user first, and giving up early would invite a second send
          const r = await request("ui/message", { role: "user", content: [{ type: "text", text: item.prompt }] }, 0);
          if (r && r.isError) throw new Error("refused");
          b.textContent = "보냈어요"; b.classList.add("sent");
        } catch {
          b.disabled = false;
          ex.textContent = "채팅창에 직접 입력해 주세요: “" + item.prompt + "”"; // right where the user tapped
        }
      });
      row.append(b);
    }
    list.append(s);
  }
};
`,
});

// #93: get_coaching_status -> the user's coach. Name and mission, the load bar with its bands, four numbers, the
// coach's ranked signals, strength progress, and one button that asks the coach for this week's plan in the chat.
export const coachView = () => page({
  title: "코치",
  css: `
.mission { color: var(--text2); margin-top: 2px; }
.load { position: relative; height: 10px; border-radius: 5px; background: var(--bg2); }
.load .zone { position: absolute; top: 0; bottom: 0; left: 40%; width: 25%; background: color-mix(in srgb, var(--accent) 22%, transparent); }
.load .risk { position: absolute; top: 0; bottom: 0; left: 75%; right: 0; background: color-mix(in srgb, var(--danger) 18%, transparent); border-radius: 0 5px 5px 0; }
.load .mark { position: absolute; top: -4px; width: 4px; height: 18px; margin-left: -2px; border-radius: 2px; background: var(--text); transition: left 240ms var(--ease); }
.ticks { display: flex; justify-content: space-between; position: relative; height: 14px; }
.ticks span { position: absolute; transform: translateX(-50%); }
.grid4 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 16px; }
.grid4 .v { font-size: 18px; font-weight: 500; font-variant-numeric: tabular-nums; }
.sig { list-style: none; margin: 0; padding: 0; }
.sig li { display: flex; gap: 10px; padding: 8px 0; border-bottom: 0.5px solid var(--line); }
.sig li:last-child { border-bottom: 0; }
.sig .dot { flex: none; width: 8px; height: 8px; border-radius: 4px; margin-top: 6px; background: var(--text3); }
.sig .lv-warn .dot { background: var(--danger); }
.sig .lv-good .dot { background: var(--accent); }
.lifts { list-style: none; margin: 0; padding: 0; }
.lifts li { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; }
.ask { width: 100%; }
`,
  body: `${SKELETON}
<p id="err" class="cap" hidden>코치 정보를 불러오지 못했어요. 잠시 뒤 다시 불러 주세요.</p>
<main id="main" class="stack" hidden>
  <div><div class="row"><h1 id="name"></h1><span id="by" class="cap"></span></div><div id="mission" class="mission"></div></div>
  <div>
    <div class="row"><span class="cap">훈련 부하 (최근 7일 ÷ 4주 평균)</span><span id="acwr" class="cap num"></span></div>
    <div class="load" role="img" id="loadbar"><div class="zone"></div><div class="risk"></div><div class="mark" id="mark" hidden></div></div>
    <div class="ticks cap"><span style="left:40%">0.8</span><span style="left:65%">1.3</span><span style="left:75%">1.5</span></div>
  </div>
  <div class="grid4">
    <div><div class="cap">7일 운동</div><div class="v" id="mins"></div></div>
    <div><div class="cap">운동한 날</div><div class="v" id="days"></div></div>
    <div><div class="cap">주간 체중 변화</div><div class="v" id="rate"></div></div>
    <div><div class="cap">단백질 평균 / 목표</div><div class="v" id="protein"></div></div>
  </div>
  <hr class="hair">
  <ul class="sig" id="signals"></ul>
  <p id="nosig" class="muted" hidden>지금은 특별히 짚을 점이 없어요. 하던 대로 이어가요.</p>
  <div id="liftsBox" hidden><div class="cap" style="margin-bottom:4px">근력 진행 (추정 1RM, 2주 전 대비)</div><ul class="lifts" id="lifts"></ul></div>
  <button class="primary ask" id="ask"></button>
  <div id="askNote" class="cap" hidden></div>
  <div id="disc" class="cap"></div>
</main>`,
  script: `
const BAND = { low: "낮음", ok: "적정", high: "높음", spike: "급증", no_data: "기록 부족" };
const BY = { routine: "내 루틴 기준", goal: "목표에 맞춘 코치", request: "요청한 코치", default: "기본 코치" };
let prompt = "";
view.onResult = (d) => {
  $("#skel").hidden = true;
  if (!d || !d.coach) { $("#err").hidden = false; return; }
  $("#main").hidden = false;
  $("#name").textContent = d.coach.name;
  $("#by").textContent = BY[d.coach.chosen_by] || "";
  $("#mission").textContent = d.coach.mission;
  const L = d.load || {}, pos = loadPos(L.acwr);
  $("#acwr").textContent = L.acwr == null ? BAND.no_data : fmt(L.acwr, 2) + " · " + (BAND[L.flag] || "");
  $("#mark").hidden = pos == null;
  if (pos != null) $("#mark").style.left = pos + "%";
  $("#loadbar").setAttribute("aria-label", "훈련 부하 " + (L.acwr == null ? "기록 부족" : fmt(L.acwr, 2) + ", " + (BAND[L.flag] || "")));
  $("#mins").textContent = fmt(L.last_7d_min) + "분";
  $("#days").textContent = fmt(d.recovery?.active_days_7d) + "일";
  const r = d.body?.weekly_rate_pct;
  $("#rate").textContent = r == null ? "–" : signed(r, 1) + "%";
  const n = d.nutrition || {};
  $("#protein").textContent = n.avg_protein_g == null ? "–" : fmt(n.avg_protein_g) + (n.target_protein_g ? " / " + fmt(n.target_protein_g) + "g" : "g");
  const ul = $("#signals"); ul.replaceChildren();
  for (const s of d.signals || []) {
    const li = el("li", "lv-" + s.level); li.append(el("span", "dot"), el("span", null, s.message)); ul.append(li);
  }
  $("#nosig").hidden = (d.signals || []).length > 0;
  const lifts = topLifts(d.strength?.exercises, 4);
  const lu = $("#lifts"); lu.replaceChildren();
  for (const x of lifts) {
    const li = el("li"), v = el("span", "num" + (x.change_pct > 0 ? " good" : x.change_pct < 0 ? " bad" : ""));
    // bodyweight lifts: best reps and the change in reps
    const bw = x.best_e1rm_14d == null && x.best_reps_14d != null, dr = bw && x.best_reps_prev_14d != null ? x.best_reps_14d - x.best_reps_prev_14d : null;
    if (bw) v.className = "num" + (dr > 0 ? " good" : dr < 0 ? " bad" : "");
    v.textContent = bw ? fmt(x.best_reps_14d) + "회" + (dr == null ? "" : " · " + signed(dr, 0) + "회")
      : fmt(x.best_e1rm_14d, 1) + "kg" + (x.change_pct == null ? "" : " · " + signed(x.change_pct, 1) + "%");
    li.append(el("span", null, x.exercise), v); lu.append(li);
  }
  $("#liftsBox").hidden = !lifts.length;
  prompt = coachPrompt(d.coach);
  $("#ask").textContent = coachAskLabel(d.coach);
  $("#ask").disabled = false;
  $("#askNote").hidden = true;
  $("#disc").textContent = d.disclaimer || "";
};
$("#ask").addEventListener("click", async () => {
  const b = $("#ask");
  b.disabled = true;
  try {
    // no timeout: the host may ask the user first, and giving up early would invite a second send
    const r = await request("ui/message", { role: "user", content: [{ type: "text", text: prompt }] }, 0);
    if (r && r.isError) throw new Error("refused");
    b.textContent = "보냈어요";
  } catch {
    b.disabled = false;
    $("#askNote").hidden = false;
    $("#askNote").textContent = "채팅창에 직접 입력해 주세요: “" + prompt + "”";
  }
});
`,
});
