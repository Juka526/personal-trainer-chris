// 기록 screen (#125): synced workouts and this week's numbers, from GET /ingest/workouts. All numbers come from the
// pure functions in history.js; this file only fetches and draws. Nothing is cached on disk.
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { ORIGIN } from "./links";
import {
  change, detail, formatMinutes, formatPace, graphColumns, paceTrend, sessionHr, sessions, sportSplit, typeLabel, weekTotals,
  weeklyMinutes, weekZones, zoneEdges, zoneOf, ZONE_NAMES,
} from "./history";

// Zone colors: below zone 1, then 1..5 (cool to hot).
const ZONE_COLORS = ["#636366", "#64d2ff", "#30d158", "#ffd60a", "#ff9f0a", "#ff453a"];
const NO_HR_CONSENT = "운동 중 심박수를 보려면 심박수가 포함된 건강정보 동의가 필요합니다. Claude에서 pt-chris 커넥터를 다시 연결해 동의한 뒤 \"지금 동기화\"를 눌러 주세요.";
const NO_AGE = "프로필에 출생연도를 넣으면 심박 구간을 볼 수 있습니다(채팅에서 \"내 프로필 보여줘\").";

const LIST_MAX = 30;
const TIMEOUT_MS = 15000;

async function getJson(token, path) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${ORIGIN}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    if (r.status === 401) return { error: "unauthorized" };
    if (r.status === 403) return { error: "no_consent" }; // health_consent_required (#124)
    if (!r.ok) return { error: "server" };
    return await r.json();
  } catch {
    return { error: "network" };
  } finally {
    clearTimeout(timer);
  }
}

const pct = (cur, prev) => {
  const c = change(cur, prev);
  return c == null ? "—" : `${c > 0 ? "+" : ""}${c}%`;
};
const time = (iso) => new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
const shortDate = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

// `token` null: nothing to load. `reload` changes after each successful sync so the screen picks up new workouts.
export default function HistoryScreen({ token, reload, tokenHelp }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [openId, setOpenId] = useState(null); // the open workout's id; looked up in each fresh list (review of d0e0af5)
  const [pulls, setPulls] = useState(0); // pull-to-refresh count: the open detail's graph refetches too

  // Only the latest load counts: a pull-to-refresh overlapping the first load must not be overwritten by the older one.
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!token) return;
    const mine = ++seq.current;
    setLoading(true);
    const r = await getJson(token, "/ingest/workouts");
    if (mine !== seq.current) return;
    setLoading(false);
    if (r.error) {
      return setError({
        unauthorized: tokenHelp,
        no_consent: "건강정보 처리 동의가 필요합니다. Claude에서 pt-chris 커넥터를 다시 연결해 동의한 뒤 아래로 당겨 주세요.",
      }[r.error] ?? "기록을 불러오지 못했습니다. 아래로 당겨 다시 시도해 주세요.");
    }
    setError("");
    setData({ list: sessions(r.workouts ?? []), sets: r.sets ?? [], hrMax: r.hr_max?.bpm ?? null, hrConsent: r.hr_consent !== false, at: new Date() });
  }, [token, tokenHelp]);
  // A new token starts empty; a reload after a sync keeps what is shown (and shows it if the refetch fails).
  useEffect(() => { setData(null); setOpenId(null); }, [token]);
  useEffect(() => { load(); }, [load, reload]);

  const now = data?.at ?? new Date();
  const list = data?.list ?? [];
  const refresh = <RefreshControl refreshing={loading} onRefresh={() => { setPulls((n) => n + 1); load(); }} tintColor="#8e8e93" />;

  const open = openId && data ? list.find((x) => x.id === openId || x.others.some((o) => o.id === openId)) ?? null : null;
  if (open) {
    const d = detail(open, data.sets);
    const hr = sessionHr(open);
    return (
      <ScrollView contentContainerStyle={s.gap} refreshControl={refresh}>
        <Pressable onPress={() => setOpenId(null)}><Text style={s.link}>‹ 기록</Text></Pressable>
        <View style={s.card}>
          <Text style={s.h}>{typeLabel(open.type)}</Text>
          <Text style={s.hint}>{d.date} {time(open.start_at)}~{time(open.end_at)}</Text>
          <View style={s.grid}>
            <Stat label="시간" value={formatMinutes(d.minutes)} />
            {d.km != null && <Stat label="거리" value={`${d.km.toFixed(2)}km`} />}
            {d.secPerKm != null && <Stat label="평균 페이스" value={formatPace(d.secPerKm)} />}
            {d.kcal != null && <Stat label="활동 칼로리" value={`${d.kcal}kcal`} />}
          </View>
          {!!d.sources.length && <Text style={s.hint}>기록한 앱: {d.sources.join(", ")}{open.others.length ? " (겹친 기록은 한 번만 셉니다)" : ""}</Text>}
        </View>
        {hr && (
          <View style={s.card}>
            <Text style={s.label}>심박수</Text>
            <View style={s.grid}>
              <Stat label="평균" value={`${hr.avg}`} sub="bpm" />
              <Stat label="최고" value={`${hr.max}`} sub="bpm" />
            </View>
            <HeartGraph token={token} id={hr.id} hrMax={data.hrMax} refreshKey={`${pulls}-${reload}`} />
            {hr.zones ? <Zones zones={hr.zones} hrMax={data.hrMax} /> : <Text style={s.hint}>{NO_AGE}</Text>}
          </View>
        )}
        {!!d.sets.length && (
          <View style={s.card}>
            <Text style={s.label}>이날 기록한 세트</Text>
            {d.sets.map((x, i) => (
              <Text key={i} style={s.row}>{x.exercise} · {x.weight_kg}kg × {x.reps}회 × {x.sets}세트</Text>
            ))}
          </View>
        )}
      </ScrollView>
    );
  }

  // Inside a ScrollView so a failed first load can be pulled to retry.
  if (!data) {
    return (
      <ScrollView contentContainerStyle={s.gap} refreshControl={refresh}>
        <Text style={error ? s.error : s.hint}>{error || "불러오는 중…"}</Text>
      </ScrollView>
    );
  }
  if (!list.length) {
    return (
      <ScrollView contentContainerStyle={s.gap} refreshControl={refresh}>
        {!!error && <Text style={s.error}>{error}</Text>}
        <Text style={s.hint}>아직 동기화된 운동이 없습니다. 동기화 탭에서 "지금 동기화"를 눌러 주세요.</Text>
      </ScrollView>
    );
  }

  const t = weekTotals(list, now);
  const weeks = weeklyMinutes(list, now);
  const top = Math.max(...weeks.map((x) => x.minutes), 1);
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const split = sportSplit(list, monthStart);
  const pace = paceTrend(list, now);
  const zones = weekZones(list, now);
  const hasHr = list.some((x) => sessionHr(x));

  return (
    <ScrollView contentContainerStyle={s.gap} refreshControl={refresh}>
      {!!error && <Text style={s.error}>{error}</Text>}
      <View style={s.card}>
        <Text style={s.label}>이번 주</Text>
        <View style={s.grid}>
          <Stat label="운동" value={`${t.this.count}회`} sub={pct(t.this.count, t.last.count)} />
          <Stat label="시간" value={formatMinutes(t.this.minutes)} sub={pct(t.this.minutes, t.last.minutes)} />
          <Stat label="거리" value={`${t.this.km}km`} sub={pct(t.this.km, t.last.km)} />
          <Stat label="활동 칼로리" value={`${t.this.kcal}`} sub={pct(t.this.kcal, t.last.kcal)} />
        </View>
        <Text style={s.hint}>지난주 대비 · 지난주 {t.last.count}회 {formatMinutes(t.last.minutes)}</Text>
      </View>

      {!data.hrConsent && (
        <View style={s.card}>
          <Text style={s.label}>심박수</Text>
          <Text style={s.hint}>{NO_HR_CONSENT}</Text>
        </View>
      )}

      {(zones || hasHr) && (
        <View style={s.card}>
          <Text style={s.label}>이번 주 심박 구간</Text>
          {zones ? <Zones zones={zones} hrMax={data.hrMax} /> : <Text style={s.hint}>{data.hrMax ? "이번 주에는 심박이 기록된 운동이 없습니다." : NO_AGE}</Text>}
        </View>
      )}

      <View style={s.card}>
        <Text style={s.label}>최근 12주 운동 시간</Text>
        <View style={s.bars}>
          {weeks.map((x) => (
            <View key={x.week} style={s.barCol}>
              <View style={[s.bar, { height: Math.max(2, (x.minutes / top) * 96) }]} />
            </View>
          ))}
        </View>
        <View style={s.between}>
          <Text style={s.hint}>{shortDate(weeks[0].week)}</Text>
          <Text style={s.hint}>최고 {formatMinutes(top)}</Text>
          <Text style={s.hint}>이번 주</Text>
        </View>
      </View>

      {!!split.length && (
        <View style={s.card}>
          <Text style={s.label}>이번 달 종목</Text>
          {split.map((x) => (
            <View key={x.type} style={s.gapSmall}>
              <View style={s.between}>
                <Text style={s.row}>{typeLabel(x.type)}</Text>
                <Text style={s.hint}>{formatMinutes(x.minutes)} · {Math.round(x.share * 100)}%</Text>
              </View>
              <View style={s.track}><View style={[s.fill, { width: `${x.share * 100}%` }]} /></View>
            </View>
          ))}
        </View>
      )}

      {pace.runs.length >= 2 && (
        <View style={s.card}>
          <Text style={s.label}>달리기 평균 페이스</Text>
          <View style={s.grid}>
            {pace.recent != null && <Stat label="최근 4주" value={formatPace(pace.recent)} />}
            {pace.before != null && <Stat label="그 전 8주" value={formatPace(pace.before)} />}
          </View>
          {pace.changePct != null && (
            <Text style={s.hint}>{pace.changePct < 0 ? `${-pace.changePct}% 빨라졌습니다` : pace.changePct > 0 ? `${pace.changePct}% 느려졌습니다` : "같습니다"}</Text>
          )}
        </View>
      )}

      <View style={s.card}>
        <Text style={s.label}>최근 운동</Text>
        {list.slice(0, LIST_MAX).map((x) => (
          <Pressable key={x.id} onPress={() => setOpenId(x.id)} style={s.item}>
            <View style={s.between}>
              <Text style={s.row}>{typeLabel(x.type)}</Text>
              <Text style={s.hint}>{detail(x).date.slice(5).replace("-", "/")} {time(x.start_at)}</Text>
            </View>
            <Text style={s.hint}>
              {[formatMinutes(x.minutes), x.distance_km != null ? `${x.distance_km.toFixed(1)}km` : "", x.energy_kcal != null ? `${Math.round(x.energy_kcal)}kcal` : "", sessionHr(x) ? `♥ ${sessionHr(x).avg}` : "", x.source_app ?? "", x.others.length ? `+${x.others.length} 앱` : ""].filter(Boolean).join(" · ")}
            </Text>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

// Seconds per zone as bars, with the bpm range of each zone (zones by % of max HR estimated from age).
function Zones({ zones, hrMax }) {
  const total = zones.reduce((a, b) => a + b, 0) || 1;
  const edges = hrMax ? zoneEdges(hrMax) : [];
  return (
    <View style={s.gapSmall}>
      {zones.map((sec, i) => (i === 0 && !sec ? null : (
        <View key={i} style={s.gapSmall}>
          <View style={s.between}>
            <Text style={s.row}>{ZONE_NAMES[i]}{edges.length ? `  ${i ? edges[i - 1] : ""}${i ? (i < 5 ? `-${edges[i] - 1}` : "+") : `<${edges[0]}`}` : ""}</Text>
            <Text style={s.hint}>{formatMinutes(Math.round(sec / 60))} · {Math.round((sec / total) * 100)}%</Text>
          </View>
          <View style={s.track}><View style={[s.fill, { width: `${(sec / total) * 100}%`, backgroundColor: ZONE_COLORS[i] }]} /></View>
        </View>
      )))}
      {!!hrMax && <Text style={s.hint}>최대 심박 {hrMax}bpm(나이로 추정, 208 - 0.7 × 나이) 기준</Text>}
    </View>
  );
}

// One workout's heart rate over time, fetched when the detail opens; columns colored by zone.
function HeartGraph({ token, id, hrMax, refreshKey }) {
  const [hr, setHr] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setHr(null);
    setFailed(false);
    getJson(token, `/ingest/workout-hr?id=${encodeURIComponent(id)}`).then((r) => {
      if (!live) return;
      if (r.error) setFailed(true);
      else setHr(r);
    });
    return () => { live = false; };
  }, [token, id, refreshKey]);
  if (failed) return <Text style={s.hint}>심박 그래프를 불러오지 못했습니다.</Text>;
  if (!hr) return <Text style={s.hint}>심박 그래프 불러오는 중…</Text>;
  const cols = graphColumns(hr.bpm);
  const vals = cols.filter((v) => v != null);
  const lo = Math.min(...vals) - 5, hi = Math.max(...vals) + 5;
  return (
    <View style={s.gapSmall}>
      <View style={s.hrGraph}>
        {cols.map((v, i) => (
          <View key={i} style={s.barCol}>
            {v != null && <View style={[s.bar, { height: Math.max(2, ((v - lo) / (hi - lo)) * 96), backgroundColor: ZONE_COLORS[zoneOf(v, hrMax) ?? 2] }]} />}
          </View>
        ))}
      </View>
      <View style={s.between}>
        <Text style={s.hint}>시작</Text>
        <Text style={s.hint}>{Math.round(lo + 5)}-{Math.round(hi - 5)}bpm</Text>
        <Text style={s.hint}>끝</Text>
      </View>
    </View>
  );
}

function Stat({ label, value, sub }) {
  return (
    <View style={s.stat}>
      <Text style={s.big}>{value}</Text>
      <Text style={s.hint}>{label}{sub ? ` ${sub}` : ""}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  gap: { gap: 12, paddingBottom: 24 },
  gapSmall: { gap: 4 },
  card: { backgroundColor: "#1c1c1e", borderRadius: 16, padding: 16, gap: 12 },
  label: { color: "#fff", fontSize: 17, fontWeight: "600" },
  h: { color: "#fff", fontSize: 24, fontWeight: "700" },
  hint: { color: "#8e8e93", fontSize: 14 },
  error: { color: "#ff453a", fontSize: 14 },
  row: { color: "#fff", fontSize: 15 },
  link: { color: "#0a84ff", fontSize: 17 },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 12 },
  stat: { width: "50%" },
  big: { color: "#fff", fontSize: 26, fontWeight: "700", fontVariant: ["tabular-nums"] },
  bars: { flexDirection: "row", alignItems: "flex-end", height: 100, gap: 4 },
  hrGraph: { flexDirection: "row", alignItems: "flex-end", height: 100, gap: 1 },
  barCol: { flex: 1, justifyContent: "flex-end" },
  bar: { backgroundColor: "#30d158", borderRadius: 3 },
  between: { flexDirection: "row", justifyContent: "space-between" },
  track: { height: 6, backgroundColor: "#2c2c2e", borderRadius: 3 },
  fill: { height: 6, backgroundColor: "#30d158", borderRadius: 3 },
  item: { gap: 2, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#38383a" },
});
