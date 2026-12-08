// #62: pure view logic. The server imports it (say lines) and src/ui/shell.js (LOGIC) inlines the same functions into
// the MCP Apps views with Function#toString, so keep every function self-contained: no imports, no outer references.

// Trailing average over the last n calendar days for each point (dates YYYY-MM-DD, sorted), rounded to 0.1.
export function movingAvg(dates, values, n) {
  return values.map((_, i) => {
    const end = Date.parse(dates[i]);
    let sum = 0, count = 0;
    for (let j = i; j >= 0 && end - Date.parse(dates[j]) < n * 86400000; j--) { sum += values[j]; count++; }
    return Math.round((sum / count) * 10) / 10;
  });
}

// SVG path "M x y L x y ..." for values spread over a w*h box with `pad` inside each edge. Higher values sit higher.
// domain [lo, hi] lets several lines share one scale; a flat or single-point series sits on the middle line.
export function linePath(values, w, h, pad, domain) {
  if (!values.length) return "";
  const lo = domain ? domain[0] : Math.min(...values), hi = domain ? domain[1] : Math.max(...values);
  const r = (x) => Math.round(x * 10) / 10;
  const x = (i) => (values.length === 1 ? w / 2 : pad + (i * (w - 2 * pad)) / (values.length - 1));
  const y = (v) => (hi === lo ? h / 2 : pad + ((hi - v) * (h - 2 * pad)) / (hi - lo));
  return values.map((v, i) => `${i ? "L" : "M"}${r(x(i))} ${r(y(v))}`).join(" ");
}

// value + delta, clamped to [min, max], rounded to 0.01 so 0.1 + 0.2 steps stay clean.
export function stepValue(value, delta, { min, max }) {
  return Math.min(max, Math.max(min, Math.round((value + delta) * 100) / 100));
}

// Set table rows [{exercise, sets: [{weight_kg, reps, done}]}] -> log_sets calls. Each done set keeps its own weight and
// reps; consecutive equal sets merge into one entry (at most maxSets each). Batches hold at most `max` entries, and
// each lists the [row, set] positions it saves so the card can clear exactly those after a success.
export function saveBatches(date, rows, max, maxSets = 100) {
  const batches = [];
  let cur = null;
  rows.forEach((r, ri) => {
    const exercise = String(r.exercise ?? "").trim();
    if (!exercise) return;
    let prev = null;
    (r.sets ?? []).forEach((s, si) => {
      if (!s.done) return;
      if (!(prev && prev.weight_kg === s.weight_kg && prev.reps === s.reps && prev.sets < maxSets)) {
        if (!cur || cur.args.entries.length >= max) { cur = { args: { date, entries: [] }, sets: [] }; batches.push(cur); }
        prev = { exercise, weight_kg: s.weight_kg, reps: s.reps, sets: 0 };
        cur.args.entries.push(prev);
      }
      prev.sets += 1;
      cur.sets.push([ri, si]);
    });
  });
  return batches;
}

// Today's date in Korea (UTC+9), the same rule as the server's seoulDate, computed when the user saves.
export function seoulToday(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
}

// get_today last_sets.entries -> the workout card's set table: one card per exercise (first-seen order), one row
// per set, each starting at last time's weight and reps and showing them as `prev`.
export function planRows(entries) {
  const by = new Map();
  for (const e of entries ?? []) {
    if (!by.has(e.exercise)) by.set(e.exercise, { exercise: e.exercise, sets: [] });
    for (let k = 0; k < (e.sets ?? 1); k++) {
      by.get(e.exercise).sets.push({ weight_kg: e.weight_kg, reps: e.reps, prev: e.target || e.saved ? null : { weight_kg: e.weight_kg, reps: e.reps }, done: false, ...(e.saved ? { saved: true } : {}) });
    }
  }
  return [...by.values()];
}

// One sentence to read aloud after log_sets, e.g. on the Apple Watch where no UI renders.
export function saySets(entries) {
  const one = (e) => `${e.exercise} ${e.weight_kg ? `${e.weight_kg}kg` : "맨몸"} ${e.reps}회 ${e.sets ?? 1}세트`;
  return `${entries.map(one).join(", ")} 저장했어요.`;
}

// Two short sentences for get_today: food against the target, then the last strength session.
export function sayToday(today) {
  const m = today.meals ?? {}, eaten = Math.round(m.total?.kcal ?? 0), left = m.remaining ? Math.round(m.remaining.kcal) : null;
  const food = left === null ? `오늘 기록한 식사는 ${eaten}kcal예요.`
    : left >= 0 ? `오늘 ${eaten}kcal 먹었고 ${left}kcal 남았어요.`
    : `오늘 ${eaten}kcal 먹어서 목표보다 ${-left}kcal 많아요.`;
  const s = today.last_sets;
  // 예요 after a vowel, 이에요 after a final consonant (batchim); non-Hangul endings read as a vowel.
  const copula = (w) => { const c = w.charCodeAt(w.length - 1) - 0xac00; return c >= 0 && c < 11172 && c % 28 ? "이에요" : "예요"; };
  const names = s?.exercises?.join(", ") ?? "";
  const lift = s?.date
    ? `마지막 근력 운동은 ${Number(s.date.slice(5, 7))}월 ${Number(s.date.slice(8, 10))}일 ${names}${copula(names)}.`
    : "아직 기록한 근력 운동이 없어요.";
  const rt = today.routine, day = rt?.days?.[rt.today?.index];
  if (!day) return `${food} ${lift}`;
  return `${food} ${lift} ${rt.today.uncertain ? `지난번에 어느 루틴 날을 했는지 확실하지 않아요. 오늘 할 날을 확인해 주세요.` : rt.today.done_today ? `오늘 ${day.name} 루틴 기록이 있어요.` : `다음 루틴은 ${day.name} 차례예요.`}`;
}

// Index of the point nearest to x on a linePath(values, w, h, pad) chart with n points; -1 when empty.
export function nearestIndex(x, n, w, pad) {
  if (n < 1) return -1;
  if (n === 1) return 0;
  const i = Math.round(((x - pad) * (n - 1)) / (w - 2 * pad));
  return Math.min(n - 1, Math.max(0, i));
}

// #73 profile card: the fields it asks for, in card order, that are still empty. Weight is the latest measurement.
export function profileGaps(p) {
  return ["sex", "birth_year", "height_cm", "weight_kg", "activity", "goal"].filter((k) => p?.[k] == null);
}

// Profile card form (strings from inputs) -> {ok, profile: set_profile args of changed fields, weight_kg | null},
// or {ok: false, error: field}. limits = validate.js PROFILE_LIMITS; year bounds the birth year like the server.
export function profileSave(saved, form, year, limits) {
  const profile = {};
  let weight_kg = null;
  const n = (v) => (v === "" || v == null ? null : Number(v));
  const inRange = (v, [lo, hi]) => Number.isFinite(v) && v >= lo && v <= hi;
  for (const k of ["sex", "activity", "goal"]) if (form[k] && form[k] !== saved[k]) profile[k] = form[k];
  const by = n(form.birth_year);
  if (by !== null) {
    if (!Number.isInteger(by) || by < year - limits.age[1] || by > year - limits.age[0]) return { ok: false, error: "birth_year" };
    if (by !== saved.birth_year) profile.birth_year = by;
  }
  const h = n(form.height_cm);
  if (h !== null) {
    if (!inRange(h, limits.height_cm)) return { ok: false, error: "height_cm" };
    if (h !== saved.height_cm) profile.height_cm = h;
  }
  const w = n(form.weight_kg);
  if (w !== null && w !== saved.weight_kg) {
    if (!inRange(w, limits.weight_kg)) return { ok: false, error: "weight_kg" };
    weight_kg = w;
  }
  return { ok: true, profile, weight_kg };
}

// #93 coach card: where an acwr sits on the load bar, as a percent of a 0-2 scale (clamped); null when no data.
export function loadPos(acwr) {
  if (acwr == null || !Number.isFinite(acwr)) return null;
  return Math.round(Math.min(2, Math.max(0, acwr)) * 50 * 10) / 10;
}

// #93 coach card: the sentence the "ask the coach" button sends, naming the coach so the model answers as it.
export function coachPrompt(coach) {
  // the self-trainer follows the user's routine, so it asks for the next day rather than a new plan
  if (coach?.id === "self") return `${coach.name}, 내 루틴 다음 차례와 지난번 기록 알려 줘.`;
  return `${coach?.name ?? "코치"}, 내 데이터로 이번 주 계획을 짜 줘.`;
}

// The coach card's button label: says what coachPrompt asks.
export function coachAskLabel(coach) {
  return coach?.id === "self" ? "다음 차례 묻기" : "이번 주 계획 묻기";
}

// The set the steppers edit: the picked row, else the first set not yet done, else (all done, e.g. after 전부 완료)
// the last done set not saved yet. Saved sets are read-only, so never one of them; -1 = none.
export function stepperSet(sets, sel) {
  if (sel != null && sets[sel] && !sets[sel].saved) return sel;
  const next = sets.findIndex((x) => !x.done && !x.saved);
  if (next >= 0) return next;
  return sets.findLastIndex((x) => x.done && !x.saved);
}

// #93 coach card: at most n weighted lifts, the biggest change first (either way), then those with no change yet.
// Bodyweight lifts (best reps) count too: their move is the change in reps as a percent.
export function topLifts(exercises, n) {
  const move = (x) => (x.change_pct != null ? x.change_pct
    : x.best_reps_14d != null && x.best_reps_prev_14d ? ((x.best_reps_14d - x.best_reps_prev_14d) / x.best_reps_prev_14d) * 100 : null);
  const w = (exercises || []).filter((x) => x.best_e1rm_14d != null || x.change_pct != null || x.best_reps_14d != null);
  const moved = w.filter((x) => move(x) != null).sort((a, b) => Math.abs(move(b)) - Math.abs(move(a)));
  return [...moved, ...w.filter((x) => move(x) == null)].slice(0, n);
}

// #98 "전부 완료": every set not yet saved is done; sets an earlier save already stored stay out of the next save.
export function markAllDone(rows) {
  for (const r of rows) for (const x of r.sets) if (!x.saved) x.done = true;
  return rows;
}
