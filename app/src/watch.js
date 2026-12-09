// Pure: pending workouts from GET /ingest/watch-workouts -> the flat shape the Swift module (modules/pt-watch)
// maps 1:1 onto Apple WorkoutKit, and the module's results -> the POST /ingest/watch-workouts/ack body (#64).
// No React Native imports, so node:test runs it against the server's own validator (test/app-watch.test.js).

// WorkoutKit plans need a UUID. Derived from the server id so the same workout is never scheduled twice:
// the Swift module (modules/pt-watch) skips any plan whose UUID is already on the watch. Prefix "7074636b" is "ptck".
// The last group holds 12 hex digits, so ids must be below 2^48.
export function planUuid(id) {
  if (!Number.isSafeInteger(id) || id < 1 || id >= 2 ** 48) throw new Error("invalid_id");
  return `7074636b-0000-4000-8000-${id.toString(16).padStart(12, "0")}`;
}

const r4 = (x) => Math.round(x * 10000) / 10000;

function goal(g) {
  if (g.type === "time") return { type: "time", value: g.seconds };
  if (g.type === "distance") return { type: "distance", value: g.meters };
  return { type: "open" };
}
// WorkoutKit has no pace alert, only speed: m/s = 1000 / (s/km). The slower pace (max seconds) is the lower speed.
function alert(a) {
  switch (a.type) {
    case "pace": return { type: "speed", min: r4(1000 / a.max_sec_per_km), max: r4(1000 / a.min_sec_per_km) };
    case "heart_rate": return { type: "heart_rate", min: a.min_bpm, max: a.max_bpm };
    case "heart_rate_zone": return { type: "heart_rate_zone", zone: a.zone };
    case "power": return { type: "power", min: a.min_watts, max: a.max_watts };
    case "cadence": return { type: "cadence", min: a.min_rpm, max: a.max_rpm };
    default: return undefined;
  }
}
const step = (s) => ({ ...(s.purpose ? { purpose: s.purpose } : {}), goal: goal(s.goal), ...(s.alert ? { alert: alert(s.alert) } : {}) });

export function toNativePlan(w) {
  const [year, month, day] = w.date.split("-").map(Number);
  const p = { id: w.id, uuid: planUuid(w.id), sport: w.sport, location: w.location, title: w.title, year, month, day };
  if (w.time) [p.hour, p.minute] = w.time.split(":").map(Number);
  if (w.warmup) p.warmup = step(w.warmup);
  p.blocks = w.blocks.map((b) => ({ iterations: b.repeat, steps: b.steps.map(step) }));
  if (w.cooldown) p.cooldown = step(w.cooldown);
  return p;
}

// Errors that clear up on their own: not acked, so the workout stays pending and is tried again on the next run.
export const RETRY_ERRORS = ["watch_full"];
// Any error text -> a short code the server accepts (it rejects the whole ack for one bad error string).
export const ERROR_CODE_MAX = 40; // must fit the server's WATCH_ACK_ERROR_MAX (test/app-watch.test.js)
export const errorCode = (e) => {
  const code = String(e ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, ERROR_CODE_MAX).replace(/_+$/, "");
  return code || "unknown";
};

// Native results [{id, ok, error?}] and the ids removed from the watch after a cancel -> ack body, or null when
// there is nothing to report.
export function ackBody(results, canceled = []) {
  const out = [];
  for (const r of results) {
    if (r.ok) out.push({ id: r.id, ok: true });
    else if (!RETRY_ERRORS.includes(errorCode(r.error))) out.push({ id: r.id, ok: false, error: errorCode(r.error) });
  }
  const body = { ...(out.length ? { results: out } : {}), ...(canceled.length ? { canceled } : {}) };
  return Object.keys(body).length ? body : null;
}

// One watch run at a time, tied to the token it was read with (reviews of 6d6c9f7 and e57ea34). `gen` is read
// together with the token; reset() (token saved or forgotten) bumps it, so a run with an older token never starts,
// or never shows its result (an old 401). Runs of the same generation share the one in flight (a second GET would
// find nothing left and wipe the first one's line). A newer-generation run waits for the older one to finish.
// run(token, g, {quiet}): the re-check when the app comes back to the front. sync(token, quiet) may skip its first
// fetch failure (offline). A quiet run shows only a line with news: "nothing to do" ("") keeps the line the last
// check left, unless that was a failure (then it clears it). A press (not quiet) joining a quiet run in flight makes
// it not quiet, so the press still gets its failure line.
export function watchRunner(sync, show) {
  let gen = 0, current = null, queued = null; // { g, p, mode }
  let lastFailed = false;
  const start = (token, g, mode) => {
    if (g !== gen) return Promise.resolve();
    const p = (async () => {
      let line, failed = false;
      try { line = await sync(token, mode.quiet); } catch (e) { line = `워치 예약 실패: ${e.message}`; failed = true; }
      if (g !== gen) return;
      if (mode.quiet && !line) { if (lastFailed) { show(""); lastFailed = false; } return; }
      show(line);
      lastFailed = failed;
    })().finally(() => { if (current?.p === p) current = null; });
    current = { g, p, mode };
    return p;
  };
  const run = (token, g, { quiet = false } = {}) => {
    if (g !== gen) return Promise.resolve();
    if (current?.g === g) { if (!quiet) current.mode.quiet = false; return current.p; }
    if (!current) return start(token, g, { quiet });
    if (queued?.g === g) { if (!quiet) queued.mode.quiet = false; return queued.p; }
    const mode = { quiet };
    const p = current.p.then(() => { if (queued?.p === p) queued = null; return start(token, g, mode); });
    queued = { g, p, mode };
    return p;
  };
  return { gen: () => gen, reset: () => { gen += 1; queued = null; lastFailed = false; show(""); }, run };
}
