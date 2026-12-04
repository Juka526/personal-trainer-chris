// #62: the three MCP Apps views. Each renders the tool's structuredContent; the tools still answer in text for
// clients without UI. Inline cards: one main figure or chart, at most two actions, no nested scrolling.
import { page } from "./shell.js";

const SKELETON = `<div id="skel" class="stack" aria-hidden="true"><div class="skel" style="width:40%"></div><div class="skel" style="width:70%"></div><div class="skel" style="height:96px"></div></div>`;

// get_body_history -> weight trend. Values from different devices are not comparable, so the chart shows the device
// with the most rows (the response lists devices by count) and says so.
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
view.onResult = (d) => {
  $("#skel").hidden = true;
  if (!d) return;
  const device = d.devices && d.devices.length ? d.devices[0].device : null;
  const byDate = new Map();
  if (d.rows) for (const r of d.rows) if (r.weight_kg != null && r.device === device) byDate.set(r.date, r.weight_kg);
  if (d.groups) for (const g of d.groups) if (g.avg_weight_kg != null && g.device === device) byDate.set(g.period, g.avg_weight_kg);
  const pts = [...byDate].sort((a, b) => a[0].localeCompare(b[0]));
  if (!pts.length) { $("#empty").hidden = false; return; }
  $("#main").hidden = false;
  const vals = pts.map((p) => p[1]), avg = movingAvg(vals, d.groups ? 1 : 7);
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
  if (d.devices.length > 1) { $("#device").hidden = false; $("#device").textContent = device || "기기 미지정"; }
  const W = 320, H = 160, P = 12, lo = Math.floor(Math.min(...vals) - 0.5), hi = Math.ceil(Math.max(...vals) + 0.5);
  const svg = $("#chart"), ns = "http://www.w3.org/2000/svg";
  const add = (tag, attrs) => { const n = document.createElementNS(ns, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); svg.appendChild(n); return n; };
  svg.setAttribute("aria-label", "체중 " + fmt(first[1], 1) + "kg에서 " + fmt(last[1], 1) + "kg");
  for (const [v, y] of [[hi, P], [lo, H - P]]) {
    add("line", { class: "grid", x1: 0, x2: W - 36, y1: y, y2: y });
    add("text", { x: W, y: y + 4, "text-anchor": "end" }).textContent = v + "kg";
  }
  const plotW = W - 40;
  if (!d.groups) add("path", { class: "raw", d: linePath(vals, plotW, H, P, [lo, hi]) });
  add("path", { class: "avg", d: linePath(avg, plotW, H, P, [lo, hi]) });
  const lastY = P + ((hi - avg[avg.length - 1]) * (H - 2 * P)) / (hi - lo);
  add("circle", { class: "dot", cx: pts.length === 1 ? plotW / 2 : plotW - P, cy: lastY, r: 3 });
  const yOf = (v) => P + ((hi - v) * (H - 2 * P)) / (hi - lo);
  const xOf = (i) => (pts.length === 1 ? plotW / 2 : P + (i * (plotW - 2 * P)) / (pts.length - 1));
  const cross = add("line", { class: "cross", y1: 0, y2: H, visibility: "hidden" });
  const pick = add("circle", { class: "pick", r: 4, visibility: "hidden" });
  const at = (e) => {
    const r = svg.getBoundingClientRect();
    const i = nearestIndex(((e.clientX - r.left) * W) / r.width, pts.length, plotW, P);
    for (const n of [cross, pick]) n.setAttribute("visibility", "visible");
    cross.setAttribute("x1", xOf(i)); cross.setAttribute("x2", xOf(i));
    pick.setAttribute("cx", xOf(i)); pick.setAttribute("cy", yOf(pts[i][1]));
    head(i);
  };
  const off = () => { for (const n of [cross, pick]) n.setAttribute("visibility", "hidden"); head(-1); };
  svg.addEventListener("pointerdown", at);
  svg.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || e.buttons || e.pressure) at(e); });
  for (const t of ["pointerleave", "pointerup", "pointercancel"]) svg.addEventListener(t, off);
};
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
  $("#title").textContent = MEAL_NAMES[d.meal_type] || "식사";
  const ul = $("#items"); ul.innerHTML = "";
  for (const it of d.saved) {
    const li = el("li"), left = el("div");
    left.append(el("span", null, it.name + " "), el("span", "cap num", fmt(it.amount) + it.unit));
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
      c.append(el("div", "cap", label), el("div", "num", fmt(d.day_total[k]) + " / " + fmt(d.target[k]) + "g"));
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
.done { display: grid; grid-template-columns: 1fr 44px; gap: 8px; margin-top: 8px; }
.done button.primary { width: 100%; }
.done button.undo { padding: 0; color: var(--text2); font-size: 18px; }
.sets { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 8px; font-size: var(--fs-caption); color: var(--text2); font-variant-numeric: tabular-nums; }
.sets span b { font-weight: 500; color: var(--text3); margin-right: 4px; }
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
  <form id="addform" class="add"><input id="newname" placeholder="종목 추가" maxlength="40" autocomplete="off" aria-label="종목 이름"><button aria-label="종목 추가">+</button></form>
  <div class="actions"><button id="back">요약</button><button id="save" class="primary">저장</button></div>
  <p id="status" class="cap" role="status" style="margin-bottom:0"></p>
</main>`,
  script: `
const REST_SEC = 90;
let today = null, rows = [], restEnd = 0, timerId = 0;
const store = { // the in-progress workout survives a reload of the card; storage may be blocked in the sandbox
  key: () => "pt-chris-workout-" + (today && today.date),
  load() { try { return JSON.parse(localStorage.getItem(this.key())); } catch { return null; } },
  save() { try { localStorage.setItem(this.key(), JSON.stringify(rows)); } catch {} },
  clear() { try { localStorage.removeItem(this.key()); } catch {} },
};
view.onResult = (d) => {
  $("#skel").hidden = true;
  if (!d || !d.date) return;
  today = d;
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
  const saved = store.load();
  rows = Array.isArray(saved) && saved.every((r) => Array.isArray(r.done)) ? saved
    : ((d.last_sets && d.last_sets.entries) || []).map((e) => ({ exercise: e.exercise, weight_kg: e.weight_kg, reps: e.reps, done: [] }));
  show(rows.some((r) => r.done.length) ? "workout" : "summary");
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
function renderList() {
  const list = $("#list"); list.innerHTML = "";
  rows.forEach((r, i) => {
    const card = el("div", "ex");
    card.append(el("div", "name", r.exercise));
    const st = el("div", "steppers");
    st.append(
      stepper("무게", r.weight_kg ? fmt(r.weight_kg, r.weight_kg % 1 ? 1 : 0) : "맨몸", r.weight_kg ? "kg" : "", (dv) => update(i, "weight_kg", stepValue(r.weight_kg, dv, { min: 0, max: 1000 })), 2.5),
      stepper("횟수", r.reps, "회", (dv) => update(i, "reps", stepValue(r.reps, dv, { min: 1, max: 1000 })), 1));
    // Each tap records one set with the weight and reps on the steppers right now, so the weight can change between sets.
    const done = el("div", "done"), b = el("button", "primary", (r.done.length + 1) + "세트 완료"), undo = el("button", "undo");
    b.type = undo.type = "button";
    undo.setAttribute("aria-label", "마지막 세트 취소");
    undo.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
    undo.disabled = !r.done.length;
    b.onclick = () => { r.done.push({ weight_kg: r.weight_kg, reps: r.reps }); store.save(); renderList(); startRest(); };
    undo.onclick = () => { r.done.pop(); store.save(); renderList(); };
    done.append(b, undo);
    card.append(st, done);
    if (r.done.length) {
      const sets = el("div", "sets");
      r.done.forEach((x, k) => { const t = el("span"); t.append(el("b", null, String(k + 1)), (x.weight_kg ? fmt(x.weight_kg, x.weight_kg % 1 ? 1 : 0) + "kg" : "맨몸") + " × " + x.reps); sets.append(t); });
      card.append(sets);
    }
    list.append(card);
  });
  $("#save").disabled = !rows.some((r) => r.done.length);
}
function update(i, k, v) { rows[i][k] = v; store.save(); renderList(); }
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
  rows.push({ exercise: name, weight_kg: 20, reps: 10, done: [] });
  $("#newname").value = "";
  store.save(); renderList();
};
$("#save").onclick = async () => {
  const args = setsArgs(today.date, rows);
  if (!args) return;
  $("#save").disabled = true;
  $("#status").textContent = "";
  try {
    const r = await callTool("run_feature", { name: "log_sets", arguments: args });
    if (r && r.isError) throw new Error(r.content && r.content[0] && r.content[0].text);
    const said = (r.structuredContent && r.structuredContent.say) || saySets(args.entries);
    $("#status").textContent = "저장됨";
    tellModel("사용자가 운동 카드에서 근력 세트를 저장함: " + said);
    rows = rows.map((x) => Object.assign({}, x, { done: [] }));
    store.clear(); renderList();
  } catch (e) {
    $("#status").textContent = "저장 실패. 채팅으로 알려 주세요";
    $("#save").disabled = false;
  }
};
`,
});
