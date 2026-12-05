// #98 self-trainer: the user's own routine, which day is up next, and each day prefilled from last time.
// Pure: no DB, no clock. Rows are strength_sets rows {date, exercise, weight_kg, reps, sets} in date, id order.

// "벤치 프레스" and "벤치프레스" are the same exercise.
const key = (name) => name.replace(/\s+/g, "").toLowerCase();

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

// routineId: the current routine's id; a set saved from the card with this routine's day (routine_id / routine_day)
// counts as that day, which beats matching by exercise. lastRows: each exercise's rows from the last date it was done,
// looked up without a window (default: rows).
export function routineState(routine, rows, today, { routineId = null, lastRows = null } = {}) {
  const past = rows.filter((r) => r.date <= today);
  const sessions = new Map(); // date -> { names, day }
  for (const r of past) {
    const s = sessions.get(r.date) ?? sessions.set(r.date, { names: new Set(), day: null }).get(r.date);
    s.names.add(key(r.exercise));
    if (routineId != null && r.routine_id === routineId && Number.isInteger(r.routine_day) && routine.days[r.routine_day]) s.day = r.routine_day;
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
    entries: d.exercises.flatMap((e) => {
      const k = key(e.exercise), when = lastDate.get(k);
      if (!when) return [{ exercise: e.exercise, weight_kg: e.weight_kg ?? 0, reps: e.reps, sets: e.sets, target: true }];
      return last.filter((r) => r.date === when && key(r.exercise) === k)
        .map((r) => ({ exercise: e.exercise, weight_kg: r.weight_kg, reps: r.reps, sets: r.sets ?? 1 }));
    }),
  }));
  return { today: state, days };
}
