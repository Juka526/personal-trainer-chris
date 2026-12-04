// #98 self-trainer: the user's own routine, which day is up next, and each day prefilled from last time.
// Pure: no DB, no clock. Rows are strength_sets rows {date, exercise, weight_kg, reps, sets} in date, id order.

// "벤치 프레스" and "벤치프레스" are the same exercise.
const key = (name) => name.replace(/\s+/g, "").toLowerCase();

// A session matches a routine day when it holds at least half of that day's exercises; the best share wins.
function matchDay(days, names) {
  let best = -1, bestShare = 0;
  days.forEach((d, i) => {
    const want = new Set(d.exercises.map((e) => key(e.exercise)));
    const share = [...want].filter((k) => names.has(k)).length / want.size;
    if (share >= 0.5 && share > bestShare) { best = i; bestShare = share; }
  });
  return best;
}

export function routineState(routine, rows, today) {
  const past = rows.filter((r) => r.date <= today);
  const sessions = new Map(); // date -> exercise keys
  for (const r of past) (sessions.get(r.date) ?? sessions.set(r.date, new Set()).get(r.date)).add(key(r.exercise));
  // Newest session that matches a day: done today -> that day, else the one after it. None: the first day.
  let state = { index: 0, done_today: false, last_date: null };
  for (const date of [...sessions.keys()].sort().reverse()) {
    const i = matchDay(routine.days, sessions.get(date));
    if (i < 0) continue;
    state = date === today ? { index: i, done_today: true, last_date: date } : { index: (i + 1) % routine.days.length, done_today: false, last_date: date };
    break;
  }
  // Each exercise: the rows of the last date it was done, in order; never done: the routine's target (target: true).
  const lastDate = new Map();
  for (const r of past) if (!(lastDate.get(key(r.exercise)) >= r.date)) lastDate.set(key(r.exercise), r.date);
  const days = routine.days.map((d) => ({
    name: d.name,
    exercises: d.exercises,
    entries: d.exercises.flatMap((e) => {
      const k = key(e.exercise), when = lastDate.get(k);
      if (!when) return [{ exercise: e.exercise, weight_kg: e.weight_kg ?? 0, reps: e.reps, sets: e.sets, target: true }];
      return past.filter((r) => r.date === when && key(r.exercise) === k)
        .map((r) => ({ exercise: e.exercise, weight_kg: r.weight_kg, reps: r.reps, sets: r.sets ?? 1 }));
    }),
  }));
  return { today: state, days };
}
