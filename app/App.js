import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { buildPayload } from "./src/payload";
import { readHealth, SOURCE_HINT } from "./src/health";
import { parseToken, tokenHint } from "./src/token";
import { toNativePlan, ackBody } from "./src/watch";
import PtWatch from "./modules/pt-watch";

const ORIGIN = "https://personal-trainer-chris.capomatic.workers.dev";
const INGEST_URL = `${ORIGIN}/ingest/health`;
const TOKEN_KEY = "ingest_token"; // Keychain / Android Keystore only; never logged, and only its length and ends are shown
const SYNC_DAYS = 7;

// Why a pasted (or previously saved) value holds no usable token; app/src/token.js parseToken errors.
const TOKEN_ERRORS = {
  none: "토큰 형식이 맞지 않습니다. 48자 토큰(0-9, a-f)을 줄바꿈 없이 한 줄로 붙여 넣어 주세요.",
  multiple: "토큰이 여러 개 들어 있습니다. 가장 최근에 받은 토큰 하나만 붙여 넣어 주세요.",
};

// #64: workouts sent from chat ("워치로 보내줘") wait on the server until the app schedules them on the Apple Watch.
// Runs on launch and after each sync. Returns a status line, or "" when there was nothing to do.
async function syncWatch(token) {
  if (!PtWatch || !token || !(await PtWatch.isSupported())) return "";
  const auth = { Authorization: `Bearer ${token}` };
  const r = await fetch(`${ORIGIN}/ingest/watch-workouts?target=apple_watch`, { headers: auth });
  if (!r.ok) return "";
  const { workouts = [] } = await r.json();
  if (!workouts.length) return "";
  const access = await PtWatch.requestAuthorization();
  if (access !== "authorized") {
    return `워치로 보낼 운동이 ${workouts.length}개 있습니다. 운동 예약 권한을 허용해 주세요. 거절했다면 iPhone 설정 > PT Chris에서 허용한 뒤 앱을 다시 열어 주세요.`;
  }
  const results = await PtWatch.schedule(workouts.map(toNativePlan));
  const body = ackBody(results);
  if (body) {
    await fetch(`${ORIGIN}/ingest/watch-workouts/ack`, {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  }
  const done = results.filter((x) => x.ok).length;
  const failed = results.length - done;
  return `워치에 운동 ${done}개를 예약했습니다${failed ? ` (${failed}개 실패: ${[...new Set(results.filter((x) => !x.ok).map((x) => x.error))].join(", ")})` : ""}. Apple Watch '운동' 앱에서 확인하세요.`;
}

export default function App() {
  const [hint, setHint] = useState(null); // null: loading, "": no token saved, else the saved token's hint
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [watchStatus, setWatchStatus] = useState("");

  const runWatch = async (token) => {
    try { setWatchStatus(await syncWatch(token)); } catch (e) { setWatchStatus(`워치 예약 실패: ${e.message}`); }
  };

  useEffect(() => {
    // Tokens saved by an older build were only trimmed; tidy them once (or drop one that holds no single token).
    (async () => {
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
      if (token) runWatch(token);
    })().catch(() => {
      setHint("");
      setStatus("저장된 토큰을 읽거나 정리하지 못했습니다. 토큰을 다시 붙여 넣어 주세요.");
    });
  }, []);

  const saveToken = async () => {
    const { token, error } = parseToken(draft);
    if (error) return setStatus(TOKEN_ERRORS[error]);
    await SecureStore.setItemAsync(TOKEN_KEY, token);
    setDraft("");
    setHint(tokenHint(token));
    setStatus("토큰을 저장했습니다.");
  };

  const forgetToken = async () => {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    setHint("");
    setStatus("이 기기에서 토큰을 지웠습니다. 서버의 토큰까지 끊으려면 채팅에서 link_health로 새 토큰을 받으세요(이전 토큰은 그때 폐기됩니다).");
  };

  const sync = async () => {
    setBusy(true);
    setStatus("건강 데이터를 읽는 중…");
    try {
      const token = await SecureStore.getItemAsync(TOKEN_KEY);
      const body = buildPayload(await readHealth(SYNC_DAYS));
      if (!body) return setStatus(`최근 ${SYNC_DAYS}일에 보낼 데이터가 없습니다.`);
      setStatus("보내는 중…");
      const r = await fetch(INGEST_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) setStatus("토큰이 맞지 않습니다. \"이 기기에서 토큰 지우기\"를 누른 뒤, 채팅에서 link_health로 새 토큰을 받아 붙여 넣어 주세요.");
      else if (!r.ok) setStatus(`서버가 거절했습니다: ${j.error ?? r.status}`);
      else setStatus(`보냈습니다: ${j.days}일, 운동 ${j.workouts}개`);
      await runWatch(token);
    } catch (e) {
      setStatus(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.screen}>
      <Text style={s.title}>PT Chris</Text>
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
          {!!SOURCE_HINT && <Text style={s.hint}>{SOURCE_HINT}</Text>}
          <Text style={s.hint}>저장된 토큰: {hint}</Text>
          <Pressable onPress={forgetToken}><Text style={s.link}>이 기기에서 토큰 지우기</Text></Pressable>
        </View>
      )}
      {!!status && <Text style={s.status}>{status}</Text>}
      {!!watchStatus && <Text style={s.status}>{watchStatus}</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#000", padding: 20, paddingTop: 60 },
  title: { color: "#fff", fontSize: 34, fontWeight: "700", marginBottom: 24 },
  card: { backgroundColor: "#1c1c1e", borderRadius: 16, padding: 16, gap: 12 },
  label: { color: "#fff", fontSize: 17, fontWeight: "600" },
  hint: { color: "#8e8e93", fontSize: 14 },
  input: { backgroundColor: "#2c2c2e", color: "#fff", borderRadius: 10, padding: 12, fontSize: 16 },
  button: { backgroundColor: "#30d158", borderRadius: 12, padding: 14, alignItems: "center" },
  disabled: { opacity: 0.5 },
  buttonText: { color: "#000", fontSize: 17, fontWeight: "600" },
  link: { color: "#ff453a", fontSize: 15, textAlign: "center" },
  status: { color: "#fff", fontSize: 15, marginTop: 20 },
});
