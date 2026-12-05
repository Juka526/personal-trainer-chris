// #98 self-trainer: the user's own routine, which day is up next, and each day prefilled from last time.
// Pure: no DB, no clock. Rows are strength_sets rows {date, exercise, weight_kg, reps, sets} in date, id order.

// "벤치 프레스" and "벤치프레스" are the same exercise (any whitespace, any case). tools.js uses the same key.
export const exerciseKey = (name) => name.replace(/\s+/g, "").toLowerCase();
const key = exerciseKey;

// A session matches a routine day when it holds at least half of that day's exercises; the best share wins. Two days
// with the same best share (a split that repeats exercises) is a tie: the first wins, flagged so the card asks.
function matchDay(days, names) {
  let best = -1, bestShare = 0, tie = false;
  days.forEach((d, i) => {
    const want = new Set(d.exercises.map((e) => key(e.exercise)));
    const share = [...want].filter((k) => names.has(k)).length / want.size;
    if (share < 0.5) return;
    if (share > bestShare) { best = i; bestShare = share; tie = false; } else if (share === bestShare) tie = true;
  });
  return { index: best, tie };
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
    const m = s.day !== null ? { index: s.day, tie: false } : matchDay(routine.days, s.names);
    if (m.index < 0) continue;
    state = date === today ? { index: m.index, done_today: true, last_date: date } : { index: (m.index + 1) % routine.days.length, done_today: false, last_date: date };
    if (m.tie) state.uncertain = true;
    break;
  }
  // Each exercise: the rows of the last date it was done, in order; never done: the routine's target (target: true).
  const last = (lastRows ?? past).filter((r) => r.date <= today);
  const lastDate = new Map();
  for (const r of last) if (!(lastDate.get(key(r.exercise)) >= r.date)) lastDate.set(key(r.exercise), r.date);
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
      return last.filter((r) => r.date === when && key(r.exercise) === k)
        .map((r) => ({ exercise: e.exercise, weight_kg: r.weight_kg, reps: r.reps, sets: r.sets ?? 1, ...(when === today ? { saved: true } : {}) }));
    }))(new Set()),
  }));
  return { today: state, days };
}
