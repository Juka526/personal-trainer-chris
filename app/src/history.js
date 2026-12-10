// Pure: the 기록 screen's numbers (#125) from GET /ingest/workouts. No React Native imports, so node:test runs it
// (test/app-history.test.js). Server times are UTC ISO; every day and week here is the device's local time.
import { localDate } from "./payload.js";

const MIN = 60000;
const DAY = 86400000;
const ms = (t) => Date.parse(t);
const lengthMin = (w) => Math.max(0, (ms(w.end_at) - ms(w.start_at)) / MIN);
const totalsCount = (w) => (w.distance_km != null ? 1 : 0) + (w.energy_kcal != null ? 1 : 0);
// Lead record of a merged session: more totals, then longer, then earlier.
const better = (a, b) => totalsCount(b) - totalsCount(a) || lengthMin(b) - lengthMin(a) || ms(a.start_at) - ms(b.start_at);

// #56 rule: records from different apps whose overlap is at least half the shorter one are one workout.
// Same-app records never merge (they can really be back to back). Chains merge too (a~b, b~c -> one).
const sameWorkout = (a, b) => {
  if ((a.source_app ?? null) === (b.source_app ?? null)) return false;
  const shorter = Math.min(lengthMin(a), lengthMin(b));
  if (shorter <= 0) return false;
  const overlap = (Math.min(ms(a.end_at), ms(b.end_at)) - Math.max(ms(a.start_at), ms(b.start_at))) / MIN;
  return overlap >= shorter / 2;
};

// -> [{...lead, minutes, others}], newest first.
export function sessions(workouts) {
  const groups = [];
  for (const w of workouts) {
    const hits = groups.filter((g) => g.some((x) => sameWorkout(x, w)));
    const merged = hits.flat().concat(w);
    for (const h of hits) groups.splice(groups.indexOf(h), 1);
    groups.push(merged);
  }
  return groups
    .map((g) => {
      const [lead, ...others] = [...g].sort(better);
      return { ...lead, minutes: Math.round(lengthMin(lead)), others };
    })
    .sort((a, b) => ms(b.start_at) - ms(a.start_at));
}

const pad = (n) => String(n).padStart(2, "0");
const dateOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseLocal = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseLocal(s); d.setDate(d.getDate() + n); return dateOf(d); };

// Monday of the week `t` falls in, as a local date.
export function weekStart(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return dateOf(d);
}

const dayOf = (s) => localDate(s.start_at);
const sum = (list) => ({
  count: list.length,
  minutes: list.reduce((n, s) => n + s.minutes, 0),
  km: Math.round(list.reduce((n, s) => n + (s.distance_km ?? 0), 0) * 10) / 10,
  kcal: Math.round(list.reduce((n, s) => n + (s.energy_kcal ?? 0), 0)),
});

// This week (Monday until now) and all of last week, counted by each session's local start date.
export function weekTotals(list, now = new Date()) {
  const mon = weekStart(now);
  const lastMon = addDays(mon, -7);
  return {
    this: sum(list.filter((s) => dayOf(s) >= mon)),
    last: sum(list.filter((s) => dayOf(s) >= lastMon && dayOf(s) < mon)),
  };
}

// Percent vs last week, rounded; null when there's nothing to compare with.
export const change = (cur, prev) => (prev ? Math.round(((cur - prev) / prev) * 100) : null);

// The last `weeks` weeks (this one included), oldest first, minutes each.
export function weeklyMinutes(list, now = new Date(), weeks = 12) {
  const mon = weekStart(now);
  return Array.from({ length: weeks }, (_, i) => {
    const week = addDays(mon, -7 * (weeks - 1 - i));
    const next = addDays(week, 7);
    return { week, minutes: list.filter((s) => dayOf(s) >= week && dayOf(s) < next).reduce((n, s) => n + s.minutes, 0) };
  });
}

// Minutes per sport since the local date `from`, biggest first.
export function sportSplit(list, from) {
  const by = new Map();
  for (const s of list) if (dayOf(s) >= from && s.minutes > 0) by.set(s.type, (by.get(s.type) ?? 0) + s.minutes);
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  return [...by].map(([type, minutes]) => ({ type, minutes, share: minutes / total })).sort((a, b) => b.minutes - a.minutes);
}

const MIN_RUN_KM = 0.5;
const PACE_TYPES = ["running", "walking", "hiking"]; // min/km reads naturally only on foot (review of 863d17e)
const avgPace = (runs) => {
  const km = runs.reduce((n, s) => n + s.distance_km, 0);
  return km ? Math.round(runs.reduce((n, s) => n + lengthMin(s) * 60, 0) / km) : null;
};
// Running pace: each run (oldest first) and the last 28 days vs the 56 before. Faster = negative changePct.
export function paceTrend(list, now = new Date()) {
  const runs = list.filter((s) => s.type === "running" && s.distance_km >= MIN_RUN_KM && lengthMin(s) > 0);
  const t = now.getTime();
  const recent = avgPace(runs.filter((s) => ms(s.start_at) >= t - 28 * DAY));
  const before = avgPace(runs.filter((s) => ms(s.start_at) < t - 28 * DAY && ms(s.start_at) >= t - 84 * DAY));
  return {
    runs: runs.map((s) => ({ date: dayOf(s), secPerKm: Math.round((lengthMin(s) * 60) / s.distance_km) })).sort((a, b) => (a.date < b.date ? -1 : 1)),
    recent,
    before,
    changePct: recent != null && before != null ? change(recent, before) : null,
  };
}

// One session's detail; sets are matched by date only (#30), so a run on a gym day shows that day's sets too.
export function detail(s, sets = []) {
  const date = dayOf(s);
  return {
    date,
    minutes: s.minutes,
    km: s.distance_km ?? null,
    kcal: s.energy_kcal != null ? Math.round(s.energy_kcal) : null,
    ...(PACE_TYPES.includes(s.type) && s.distance_km >= MIN_RUN_KM && s.minutes > 0 ? { secPerKm: Math.round((lengthMin(s) * 60) / s.distance_km) } : {}),
    sources: [...new Set([s, ...s.others].map((x) => x.source_app).filter(Boolean))],
    sets: sets.filter((x) => x.date === date),
  };
}

const LABELS = {
  running: "달리기", walking: "걷기", cycling: "자전거", strength_training: "근력 운동", swimming: "수영", hiking: "등산",
  yoga: "요가", pilates: "필라테스", high_intensity_interval_training: "인터벌(HIIT)", other: "기타 운동",
};
export const typeLabel = (type) => LABELS[type] ?? type;
export const formatPace = (sec) => `${Math.floor(sec / 60)}'${pad(Math.round(sec % 60))}"/km`;
export const formatMinutes = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h}시간${m ? ` ${m}분` : ""}` : `${m}분`;
};

// #125 stage 2: heart rate. The server sends each workout's {avg, max, zones} (zones: seconds [below zone 1, zone
// 1..5] by % of max HR, null without a birth year) or null. -> the session's, with the id to fetch its graph by.
export function sessionHr(s) {
  const rec = [s, ...s.others].find((x) => x.hr);
  return rec ? { ...rec.hr, id: rec.id } : null;
}

// This week's seconds per zone, summed over sessions; null when no session this week has zones.
export function weekZones(list, now = new Date()) {
  const mon = weekStart(now);
  const zs = list.filter((s) => dayOf(s) >= mon).map((s) => sessionHr(s)?.zones).filter(Boolean);
  return zs.length ? zs.reduce((a, z) => a.map((x, i) => x + z[i])) : null;
}

export const ZONE_SHARES = [0.5, 0.6, 0.7, 0.8, 0.9]; // same as the server's HR_ZONES
export const ZONE_NAMES = ["50% 미만", "1 회복", "2 지구력", "3 템포", "4 역치", "5 최대"];
export const zoneEdges = (hrMax) => ZONE_SHARES.map((z) => Math.round(z * hrMax));
export const zoneOf = (bpm, hrMax) => (hrMax ? ZONE_SHARES.filter((z) => bpm >= z * hrMax).length : null);

// The detail graph: buckets averaged into at most n columns (null where a column has no sample).
export function graphColumns(bpm, n = 60) {
  const per = Math.ceil(bpm.length / n);
  const out = [];
  for (let i = 0; i < bpm.length; i += per) {
    const vals = bpm.slice(i, i + per).filter((v) => v != null);
    out.push(vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null);
  }
  return out;
}
