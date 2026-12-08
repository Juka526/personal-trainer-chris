// #98 self-trainer: the user's own routine, which day is up next, and each day prefilled from last time.
// Pure: no DB, no clock. Rows are strength_sets rows {date, exercise, weight_kg, reps, sets} in date, id order.

// "벤치 프레스" and "벤치프레스" are the same exercise (any whitespace, any case). tools.js uses the same key.
export const exerciseKey = (name) => name.replace(/\s+/g, "").toLowerCase();
const key = exerciseKey;

// A session matches a routine day when it holds at least half of that day's exercises; the best share wins, and on a
// tie the day that holds more of the session (a day that is a subset of another loses). Still equal (a split that
// repeats exercises) is a tie: the first wins, flagged so the card asks. full: the session holds the whole day.
function matchDay(days, names) {
  let best = -1, bestScore = [0, 0], tie = false, full = false;
  days.forEach((d, i) => {
    const want = new Set(d.exercises.map((e) => key(e.exercise)));
    const hit = [...want].filter((k) => names.has(k)).length;
    const score = [hit / want.size, hit / names.size];
    if (score[0] < 0.5) return;
    const cmp = score[0] - bestScore[0] || score[1] - bestScore[1];
    if (cmp > 0) { best = i; bestScore = score; tie = false; full = hit === want.size; } else if (cmp === 0) tie = true;
  });
  return { index: best, tie, full };
}

// Tags from earlier versions of the routine: a day there counts as the current day with the same name and exercises.
// olds: [{id, days}]. Returns dayOf(routine_id, routine_day) -> current day index or null.
export function oldDayMap(routine, currentId, olds) {
  const sig = (d) => d.name + "|" + d.exercises.map((e) => key(e.exercise)).sort().join(",");
  const now = routine.days.map(sig), map = new Map();
  for (const o of olds) o.days.forEach((d, i) => { const j = now.indexOf(sig(d)); if (j >= 0) map.set(o.id + ":" + i, j); });
  return (id, d) => (id === currentId ? d : map.get(id + ":" + d) ?? null);
}

// routineId: the current routine's id; a set saved from the card with a routine day (routine_id / routine_day) counts
// as that day, which beats matching by exercise. dayOf(routine_id, routine_day) maps a tag to a current day index or
// null (default: only this routine's own tags; tools.js also maps earlier versions with the same days). lastRows: each
// exercise's rows from the last date it was done, looked up without a window (default: rows).
export function routineState(routine, rows, today, { routineId = null, lastRows = null, dayOf = null } = {}) {
  const tagDay = dayOf ?? ((id, d) => (routineId != null && id === routineId ? d : null));
  const past = rows.filter((r) => r.date <= today);
  const sessions = new Map(); // date -> { names, day }
  for (const r of past) {
    const s = sessions.get(r.date) ?? sessions.set(r.date, { names: new Set(), day: null }).get(r.date);
    s.names.add(key(r.exercise));
    const d = r.routine_id != null && Number.isInteger(r.routine_day) ? tagDay(r.routine_id, r.routine_day) : null;
    if (Number.isInteger(d) && routine.days[d]) s.day = d;
  }
  // Newest session that matches a day: done today -> that day, else the one after it. None: the first day.
  let state = { index: 0, done_today: false, last_date: null };
  for (const date of [...sessions.keys()].sort().reverse()) {
    const s = sessions.get(date);
    const m = s.day !== null ? { index: s.day, tie: false, full: true } : matchDay(routine.days, s.names);
    if (m.index < 0) continue;
    // Today without a card tag counts only when it holds the whole day; a lift or two logged in chat doesn't decide.
    if (date === today && s.day === null && !m.full) continue;
    state = date === today ? { index: m.index, done_today: true, last_date: date } : { index: (m.index + 1) % routine.days.length, done_today: false, last_date: date };
    if (m.tie) state.uncertain = true;
    break;
  }
  // Each exercise: the rows of the last date it was done, in order; never done: the routine's target (target: true).
  const last = (lastRows ?? past).filter((r) => r.date <= today);
  const lastDate = new Map(), prevDate = new Map(); // newest date, and newest before today
  for (const r of last) {
    const k = key(r.exercise);
    if (!(lastDate.get(k) >= r.date)) lastDate.set(k, r.date);
    if (r.date < today && !(prevDate.get(k) >= r.date)) prevDate.set(k, r.date);
  }
  // Today's rows are saved; the rest of the last earlier session's sets (after as many sets as today holds) are to do.
  const rowsOf = (k, when) => last.filter((r) => r.date === when && key(r.exercise) === k);
  const prefill = (e, k, when) => {
    const out = rowsOf(k, when).map((r) => ({ exercise: e.exercise, weight_kg: r.weight_kg, reps: r.reps, sets: r.sets ?? 1, ...(when === today ? { saved: true } : {}) }));
    if (when !== today || !prevDate.has(k)) return out;
    let skip = out.reduce((t, x) => t + x.sets, 0);
    for (const r of rowsOf(k, prevDate.get(k))) {
      const left = (r.sets ?? 1) - Math.min(skip, r.sets ?? 1);
      skip = Math.max(0, skip - (r.sets ?? 1));
      if (left > 0) out.push({ exercise: e.exercise, weight_kg: r.weight_kg, reps: r.reps, sets: left });
    }
    return out;
  };
  const days = routine.days.map((d) => ({
    name: d.name,
    exercises: d.exercises,
    // An exercise listed twice in a day (top set + back-off) takes last time's rows once, at its first entry.
    // Rows from today are already saved: marked so the card shows them done and never sends them again.
    entries: ((seen) => d.exercises.flatMap((e) => {
      const k = key(e.exercise), when = lastDate.get(k);
      if (!when) return [{ exercise: e.exercise, weight_kg: e.weight_kg ?? 0, reps: e.reps, sets: e.sets, target: true }];
      if (seen.has(k)) return [];
      seen.add(k);
      return prefill(e, k, when);
    }))(new Set()),
  }));
  return { today: state, days };
}
