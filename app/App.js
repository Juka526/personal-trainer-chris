import { useEffect, useRef, useState } from "react";
import { AppState, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { SOURCE_HINT } from "./src/health";
import { statusLine, SYNC_DAYS } from "./src/autosync";
import { clearState, disableAuto, enableAuto, loadAuto, onResult, resetRuns, runSync, TOKEN_KEY } from "./src/sync-run";
import { subscribe } from "./background";
import { parseToken, tokenHint } from "./src/token";
import { toNativePlan, ackBody, errorCode, planUuid, RETRY_ERRORS, watchRunner } from "./src/watch";
import PtWatch from "./modules/pt-watch";
import { LINKS, openLink, ORIGIN } from "./src/links";
import HistoryScreen from "./src/HistoryScreen";

const TOKEN_HELP = "토큰이 맞지 않습니다. \"이 기기에서 토큰 지우기\"를 누른 뒤, 채팅에서 link_health로 새 토큰을 받아 붙여 넣어 주세요.";
// #114: what keeps automatic sync running, per platform.
const AUTO_HINT = Platform.OS === "ios"
  ? "앱 전환기에서 밀어 닫으면 다시 열 때까지 자동 동기화가 멈춥니다(iPhone을 재시동해도 앱을 열지 않고 이어집니다). iPhone이 잠겨 있는 동안 들어온 기록은 잠금을 푼 뒤 다음 건강 기록 변경(보통 걸음) 때 보냅니다. 끄려면 아래 \"이 기기에서 토큰 지우기\"를 누르세요."
  : "자동 동기화가 늦으면: 설정 → 애플리케이션 → PT Chris → 배터리 → 제한 없음. 멈춤이면 헬스 커넥트 → 앱 권한 → PT Chris에서 백그라운드 접근을 허용해 주세요. 끄려면 아래 \"이 기기에서 토큰 지우기\"를 누르세요.";

// After a successful button sync (permissions are settled), and on launch for a user who had it on.
// -> "" when on, else why it couldn't be turned on (shown in the status line).
async function turnOnAuto(opts) {
  try {
    await enableAuto(opts);
    return "";
  } catch (e) {
    return e.message || "자동 동기화를 켜지 못했습니다";
  } finally {
    subscribe(); // configureBackgroundTypes drops earlier JS callbacks; re-subscribe even if a later step failed
  }
}

// Why a pasted (or previously saved) value holds no usable token; app/src/token.js parseToken errors.
const TOKEN_ERRORS = {
  none: "토큰 형식이 맞지 않습니다. 48자 토큰(0-9, a-f)을 줄바꿈 없이 한 줄로 붙여 넣어 주세요.",
  multiple: "토큰이 여러 개 들어 있습니다. 가장 최근에 받은 토큰 하나만 붙여 넣어 주세요.",
};

// #64: workouts sent from chat ("워치로 보내줘") wait on the server until the app schedules them on the Apple Watch.
// Runs on launch, after each sync and when the app comes back to the front.
// Returns what watchRunner (app/src/watch.js) expects: a result line, {line, transient: true} for a failure a later
// check can undo, "" for nothing to do, null when it couldn't check. isQuiet() (the re-check when the app comes back
// to the front): an offline first fetch is then null instead of an error.
async function syncWatch(token, isQuiet = () => false) {
  if (!PtWatch || !token) return ""; // Android, or a build made before the watch module
  const auth = { Authorization: `Bearer ${token}` };
  let r;
  try {
    r = await fetch(`${ORIGIN}/ingest/watch-workouts?target=apple_watch`, { headers: auth });
  } catch (e) {
    if (isQuiet()) return null;
    throw e;
  }
  if (r.status === 401) return { line: "워치 운동을 받지 못했습니다: 토큰이 맞지 않습니다. \"이 기기에서 토큰 지우기\"를 누른 뒤, 채팅에서 link_health로 새 토큰을 받아 붙여 넣어 주세요.", transient: true };
  if (!r.ok) return r.status >= 500 ? null : { line: `워치 운동을 받지 못했습니다(${r.status}).`, transient: true }; // server outages stay quiet
  const { workouts = [], cancel = [] } = await r.json();
  if (!workouts.length && !cancel.length) return "";
  if (!(await PtWatch.isSupported())) {
    // Not acked: a canceled workout may be on the watch of another phone with this token, which removes it there.
    const what = [workouts.length ? `보낼 운동 ${workouts.length}개` : "", cancel.length ? `지울 운동 ${cancel.length}개` : ""].filter(Boolean).join(", ");
    // Any phone with this token confirms a removal, so cancels must be handled on the phone paired with that watch.
    const where = cancel.length
      ? "iOS 17 이상이고 Apple Watch와 페어링된 iPhone에서 앱을 열어 주세요(이미 워치에 예약된 운동이면 그 워치의 iPhone). 그 전까지는 취소가 끝나지 않습니다."
      : "iOS 17 이상과 페어링된 Apple Watch(watchOS 10 이상)가 있는 iPhone에서 앱을 열어 주세요.";
    return { line: `워치로 ${what}가 있지만 이 iPhone에서는 처리할 수 없습니다. ${where}`, transient: true };
  }
  const access = await PtWatch.requestAuthorization();
  if (access !== "authorized") {
    return { line: `워치로 보낼(또는 지울) 운동이 있습니다. 운동 예약 권한을 허용해 주세요. 거절했다면 iPhone 설정 > PT Chris에서 허용한 뒤 앱을 다시 열어 주세요.`, transient: true };
  }
  // Canceled from chat: remove from the watch first (frees room), then schedule the pending ones.
  const removedUuids = cancel.length ? await PtWatch.remove(cancel.map(planUuid)) : [];
  const canceled = cancel.filter((id) => removedUuids.includes(planUuid(id)));
  const results = workouts.length ? await PtWatch.schedule(workouts.map(toNativePlan)) : [];
  const body = ackBody(results, canceled);
  const codes = results.filter((x) => !x.ok).map((x) => errorCode(x.error));
  const done = results.length - codes.length;
  const full = codes.filter((c) => RETRY_ERRORS.includes(c)).length;
  const failed = codes.filter((c) => !RETRY_ERRORS.includes(c));
  if (body) {
    const a = await fetch(`${ORIGIN}/ingest/watch-workouts/ack`, {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    // Not fatal: unacked rows stay as they were and come back next run (the plan UUID check skips ones already on
    // the watch; removing one that is already gone just confirms it).
    if (!a.ok) {
      const did = [done ? `예약 ${done}개` : "", canceled.length ? `취소 ${canceled.length}개` : "", failed.length ? `실패 ${failed.length}개` : ""].filter(Boolean).join(", ");
      return { line: `워치 처리(${did})를 서버에 알리지 못했습니다(${(await a.json().catch(() => ({}))).error ?? a.status}). 앱을 다시 열면 다시 알립니다.`, transient: true };
    }
  }
  return [
    canceled.length ? `취소한 운동 ${canceled.length}개를 워치에서 지웠습니다.` : "",
    done ? `워치에 운동 ${done}개를 예약했습니다. Apple Watch '운동' 앱에서 확인하세요.` : "",
    full ? `워치 예약이 가득 차서 ${full}개는 기다리는 중입니다. 지난 운동을 워치에서 지우고 앱을 다시 열어 주세요.` : "",
    failed.length ? `${failed.length}개는 예약하지 못했습니다: ${[...new Set(failed)].join(", ")}` : "",
  ].filter(Boolean).join(" ");
}

export default function App() {
  const [hint, setHint] = useState(null); // null: loading, "": no token saved, else the saved token's hint
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [watchStatus, setWatchStatus] = useState("");
  const [auto, setAuto] = useState("");
  const [tab, setTab] = useState("sync"); // "sync" | "history" (#125), shown once a token is saved
  const [token, setToken] = useState(null); // for the 기록 screen; null when none is saved
  const [reload, setReload] = useState(0); // bumped after a sync that sent data, so 기록 refetches

  const autoFailed = useRef(""); // why turning auto sync on failed last time, "" when it worked
  const refreshAuto = async () => {
    const { state, on } = await loadAuto();
    setAuto(statusLine(state, Date.now(), { on, failed: autoFailed.current }));
  };
  // Only while the token it was started with is still the token (saving or forgetting one bumps the generation).
  const enableIfCurrent = async (gen, opts) => {
    if (gen !== watch.current.gen()) return;
    const failed = await turnOnAuto(opts);
    if (gen === watch.current.gen()) autoFailed.current = failed;
    // The token was forgotten while turning on: undo, since forgetToken's disableAuto may have run first.
    else if (!(await SecureStore.getItemAsync(TOKEN_KEY).catch(() => null))) await disableAuto().catch(() => {});
  };
  // A background run that finishes while the screen is open, or coming back to the screen, updates the line.
  useEffect(() => {
    const off = onResult((r) => {
      refreshAuto().catch(() => {});
      if (r?.code === "ok") setReload((n) => n + 1); // a background sync sent data: 기록 refetches if open
    });
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") refreshAuto().catch(() => {}); });
    return () => { off(); sub.remove(); };
  }, []);

  // One run at a time: launch and "지금 동기화" can overlap, and two runs would schedule the same pending list twice.
  // Token generation is read with the token, so a run with a token since saved over or forgotten is skipped (app/src/watch.js).
  const watch = useRef(null);
  if (!watch.current) watch.current = watchRunner(syncWatch, setWatchStatus);

  useEffect(() => {
    // An iOS observer or Android's periodic task can start the app without showing it, which also mounts this screen
    // (iOS after a reboot: a Health change was sent without opening the app, 2026-12-09, #120). Only a launch the user sees runs the watch
    // check (it may ask for permission) and turns auto sync back on. Coming back to an app that stayed alive checks
    // the watch again: workouts sent from chat meanwhile would otherwise wait for the button or a fresh start.
    // Only background -> active counts as coming back: the control center, a system dialog or a permission sheet
    // also send inactive -> active.
    let started = false, last = AppState.currentState;
    const start = () => {
      if (started) return checkWatch();
      started = true;
      launch();
    };
    if (last === "active") start();
    const sub = AppState.addEventListener("change", (s) => {
      const back = s === "active" && last === "background";
      last = s;
      if (s === "active" && (!started || back)) start();
    });
    return () => sub.remove();
  }, []);

  const checkWatch = () => {
    const gen = watch.current.gen();
    SecureStore.getItemAsync(TOKEN_KEY)
      .then((token) => token && watch.current.run(token, gen, { quiet: true })) // tidied at launch; watchRunner skips overlaps
      .catch(() => {});
  };

  const launch = () => {
    // Tokens saved by an older build were only trimmed; tidy them once (or drop one that holds no single token).
    (async () => {
      const gen = watch.current.gen();
      const saved = await SecureStore.getItemAsync(TOKEN_KEY);
      const { token = "", error } = saved ? parseToken(saved) : {};
      if (saved && token !== saved) {
        if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
        else {
          await SecureStore.deleteItemAsync(TOKEN_KEY);
          setStatus(`저장돼 있던 값을 지웠습니다. ${TOKEN_ERRORS[error]}`);
        }
      }
      setHint(token ? tokenHint(token) : "");
      setToken(token || null);
      if (token) watch.current.run(token, gen);
      if ((await loadAuto()).on) await enableIfCurrent(gen);
      await refreshAuto();
    })().catch(() => {
      setHint("");
      setStatus("저장된 토큰을 읽거나 정리하지 못했습니다. 토큰을 다시 붙여 넣어 주세요.");
    });
  };

  const saveToken = async () => {
    const { token, error } = parseToken(draft);
    if (error) return setStatus(TOKEN_ERRORS[error]);
    await SecureStore.setItemAsync(TOKEN_KEY, token);
    setDraft("");
    setHint(tokenHint(token));
    setToken(token);
    setStatus("토큰을 저장했습니다.");
    // Not run here: the user just pasted a token and may be on a phone whose watch never had a canceled workout.
    // The next launch, return to the front or sync picks the workouts up. Reset right after saving (see forgetToken).
    watch.current.reset();
    resetRuns();
    autoFailed.current = "";
    await clearState(); // the old token's results (a 401 stop) don't apply to this one
    refreshAuto().catch(() => {});
  };

  const forgetToken = async () => {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    // Right after the delete: a sync in flight sees the new generation and doesn't turn auto back on
    // (enableIfCurrent also undoes a turn-on that was already under way).
    watch.current.reset();
    resetRuns();
    autoFailed.current = "";
    await disableAuto().catch(() => {});
    await clearState();
    refreshAuto().catch(() => {});
    setHint("");
    setToken(null);
    setTab("sync");
    setStatus("이 기기에서 토큰을 지웠습니다. 서버의 토큰까지 끊으려면 채팅에서 link_health로 새 토큰을 받으세요(이전 토큰은 그때 폐기됩니다).");
  };

  // The same path as the automatic runs (src/sync-run.js), so a button press never overlaps one.
  const sync = async () => {
    setBusy(true);
    setStatus("건강 데이터를 읽고 보내는 중…");
    try {
      const gen = watch.current.gen();
      const token = await SecureStore.getItemAsync(TOKEN_KEY);
      const r = await runSync("manual");
      // The token was forgotten or replaced meanwhile: this result is about the old one.
      if (gen !== watch.current.gen()) return;
      // 401: the same token would fail the watch check too, so it is skipped rather than showing the steps twice.
      if (r.code === "unauthorized") return setStatus(TOKEN_HELP);
      // Only when the token or sync record can't be read (a locked phone, a storage error).
      if (r.skipped) return setStatus("저장된 정보를 읽지 못했습니다. 잠시 뒤 다시 눌러 주세요.");
      setStatus({
        ok: `보냈습니다: ${r.days}일, 운동 ${r.workouts}개${r.hr ? `, 운동 심박 ${r.hr}개 갱신` : ""}`,
        empty: `최근 ${SYNC_DAYS}일에 보낼 데이터가 없습니다.`,
        // 403 health_consent_required: the account signed up before the separate health-data consent.
        no_consent: "건강정보 처리 동의가 필요합니다. Claude에서 pt-chris 커넥터를 다시 연결해 동의한 뒤 다시 눌러 주세요.",
        rejected: `서버가 거절했습니다: ${r.error ?? r.status}`,
        network: r.status ? `서버가 응답하지 않았습니다(${r.status}). 잠시 뒤 다시 눌러 주세요.` : "서버에 연결하지 못했습니다. 잠시 뒤 다시 눌러 주세요.",
      }[r.code] ?? r.message ?? "");
      if (r.code === "ok" || r.code === "empty") await enableIfCurrent(gen, { justSynced: true });
      // The watch check doesn't depend on there being health data (review of e57ea34), but offline it would only
      // add a second "fetch failed" line.
      if (r.code === "network" && !r.status) return;
      await watch.current.run(token, gen);
    } catch (e) {
      setStatus(e.message);
    } finally {
      setBusy(false);
      refreshAuto().catch(() => {});
    }
  };

  const tabs = !!hint && (
    <View style={s.tabs}>
      {[["sync", "동기화"], ["history", "기록"]].map(([k, label]) => (
        <Pressable key={k} style={[s.tab, tab === k && s.tabOn]} onPress={() => setTab(k)}>
          <Text style={[s.tabText, tab === k && s.tabTextOn]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );

  // 기록 scrolls (and pulls to refresh) on its own, so it isn't nested in the sync screen's ScrollView.
  if (hint && tab === "history") {
    return (
      <View style={[s.root, s.historyRoot]}>
        <Text style={s.title}>PT Chris</Text>
        {tabs}
        <HistoryScreen token={token} reload={reload} tokenHelp={TOKEN_HELP} />
      </View>
    );
  }

  return (
    // Scrolls so the policy links below stay reachable on small screens and with large text (Apple 5.1.1(i)).
    <ScrollView style={s.root} contentContainerStyle={s.screen} keyboardShouldPersistTaps="handled">
      <Text style={s.title}>PT Chris</Text>
      {tabs}
      {hint === "" && (
        <View style={s.card}>
          <Text style={s.label}>연결 토큰</Text>
          <Text style={s.hint}>Claude 채팅에서 "건강 데이터 연결해줘"라고 하면 받는 토큰을 붙여 넣으세요.</Text>
          <TextInput style={s.input} value={draft} onChangeText={setDraft} placeholder="토큰" placeholderTextColor="#666"
            autoCapitalize="none" autoCorrect={false} secureTextEntry />
          <Pressable style={s.button} onPress={saveToken}><Text style={s.buttonText}>저장</Text></Pressable>
        </View>
      )}
      {!!hint && (
        <View style={s.card}>
          <Pressable style={[s.button, busy && s.disabled]} onPress={sync} disabled={busy}>
            <Text style={s.buttonText}>지금 동기화 (최근 {SYNC_DAYS}일)</Text>
          </Pressable>
          {!!auto && <Text style={s.label}>{auto}</Text>}
          <Text style={s.hint}>{AUTO_HINT}</Text>
          {!!SOURCE_HINT && <Text style={s.hint}>{SOURCE_HINT}</Text>}
          <Text style={s.hint}>저장된 토큰: {hint}</Text>
          <Pressable onPress={forgetToken}><Text style={s.link}>이 기기에서 토큰 지우기</Text></Pressable>
        </View>
      )}
      {!!status && <Text style={s.status}>{status}</Text>}
      {!!watchStatus && <Text style={s.status}>{watchStatus}</Text>}
      <View style={s.footer}>
        <Text style={s.hint}>건강 데이터는 이 앱이 읽기만 하고, 연결한 내 PT Chris 계정으로만 보냅니다.</Text>
        {Object.values(LINKS).map((l) => (
          <Pressable key={l.url} onPress={() => openLink(Linking, l, setStatus)}>
            <Text style={s.footerLink}>{l.label}</Text>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  screen: { flexGrow: 1, padding: 20, paddingTop: 60 },
  title: { color: "#fff", fontSize: 34, fontWeight: "700", marginBottom: 24 },
  historyRoot: { padding: 20, paddingTop: 60, paddingBottom: 0 },
  tabs: { flexDirection: "row", backgroundColor: "#1c1c1e", borderRadius: 10, padding: 2, marginBottom: 16 },
  tab: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: "center" },
  tabOn: { backgroundColor: "#3a3a3c" },
  tabText: { color: "#8e8e93", fontSize: 15, fontWeight: "600" },
  tabTextOn: { color: "#fff" },
  card: { backgroundColor: "#1c1c1e", borderRadius: 16, padding: 16, gap: 12 },
  label: { color: "#fff", fontSize: 17, fontWeight: "600" },
  hint: { color: "#8e8e93", fontSize: 14 },
  input: { backgroundColor: "#2c2c2e", color: "#fff", borderRadius: 10, padding: 12, fontSize: 16 },
  button: { backgroundColor: "#30d158", borderRadius: 12, padding: 14, alignItems: "center" },
  disabled: { opacity: 0.5 },
  buttonText: { color: "#000", fontSize: 17, fontWeight: "600" },
  link: { color: "#ff453a", fontSize: 15, textAlign: "center" },
  status: { color: "#fff", fontSize: 15, marginTop: 20 },
  footer: { marginTop: "auto", paddingTop: 24, gap: 8, paddingBottom: 24 },
  footerLink: { color: "#0a84ff", fontSize: 15 },
});
