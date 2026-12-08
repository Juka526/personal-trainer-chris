// #80: the guide card's content. One entry per non-destructive tool or feature (test/ui.test.js checks coverage),
// in the words a user would type. `prompt` is what "써보기" sends to the chat. Write tools get a question, never
// values (one tap must not log a meal, set or weight that didn't happen); link_health gets no button (a new code
// stops the old one on every device).
export const GUIDE = [
  { title: "시작", items: [
    { tool: "get_profile", title: "내 프로필", summary: "성별·나이·키·체중과 하루 목표 칼로리를 한눈에 봐요.", prompt: "내 프로필 보여줘" },
    { tool: "set_profile", title: "프로필 바꾸기", summary: "키, 활동량, 목표(감량·유지·증량)를 바꿔요.", prompt: "프로필 바꾸고 싶어" },
    { tool: "calc_macros", title: "하루 칼로리 계산", summary: "내 몸과 목표에 맞는 칼로리와 탄단지를 계산해요.", prompt: "하루에 몇 칼로리 먹어야 해?" },
  ] },
  { title: "오늘", items: [
    { tool: "get_today", title: "오늘 요약과 운동 시작", summary: "남은 칼로리, 걸음, 체중을 보고 지난번 기록으로 운동을 시작해요.", prompt: "오늘 뭐 해?" },
  ] },
  { title: "코치", items: [
    { tool: "get_coaching_status", title: "내 코치", summary: "목표(감량·유지·근성장)에 맞는 코치가 운동량, 근력 변화, 체중, 단백질을 보고 짚어 줘요.", prompt: "코치 불러줘" },
  ] },
  { title: "셀프 트레이너", items: [
    { tool: "save_routine", title: "내 루틴 저장", summary: "지금 하고 있는 분할·종목·세트를 그대로 저장해요. 오늘 카드가 다음 차례를 지난번 기록으로 채워 줘요.", prompt: "내 운동 루틴 저장하고 싶어" },
    { tool: "get_routine", title: "오늘 루틴 차례", summary: "내 루틴에서 오늘 할 차례와 지난번 무게·횟수를 봐요.", prompt: "오늘 루틴 뭐 할 차례야?" },
  ] },
  { title: "식단", items: [
    { tool: "search_food", title: "음식 칼로리 찾기", summary: "식약처 데이터로 한국 음식의 칼로리와 영양소를 찾아요.", prompt: "김치찌개 1인분 칼로리 알려줘" },
    { tool: "log_meal", title: "식사 기록", summary: "먹은 걸 말하면 기록하고 오늘 남은 칼로리를 알려줘요.", prompt: "먹은 거 기록하고 싶어" },
    { tool: "get_meal_log", title: "식사 기록 보기", summary: "날짜별로 먹은 것과 합계를 봐요.", prompt: "어제 뭐 먹었는지 보여줘" },
  ] },
  { title: "운동", items: [
    { tool: "log_sets", title: "세트 기록", summary: "종목, 무게, 횟수, 세트를 말로 기록해요.", prompt: "운동한 거 기록하고 싶어" },
    { tool: "get_set_history", title: "세트 기록 보기", summary: "종목별 기록을 보고 다음 무게를 정해요.", prompt: "벤치프레스 최근 기록 보여줘" },
    { tool: "get_workout_history", title: "운동 기록", summary: "워치와 건강 앱에 남은 달리기·자전거·헬스 기록을 봐요.", prompt: "이번 주 운동 기록 보여줘" },
    { tool: "save_plan", title: "플랜 저장", summary: "함께 정한 운동·식단 플랜을 저장해 다음 대화에서도 이어가요.", prompt: "운동 플랜 같이 짜 줘" },
    { tool: "get_current_plan", title: "지금 플랜 보기", summary: "저장한 운동·식단 플랜을 다시 봐요.", prompt: "지금 운동 플랜 보여줘" },
    { tool: "send_workout_to_watch", title: "워치로 운동 보내기", summary: "인터벌·거리·페이스 목표를 짠 운동을 Apple Watch '운동' 앱에 보내요. iPhone의 PT Chris 앱을 열면 예약돼요.", prompt: "오늘 할 인터벌 러닝을 워치로 보내고 싶어" },
    { tool: "get_watch_workouts", title: "워치로 보낸 운동", summary: "보낸 운동이 워치에 들어갔는지 확인해요.", prompt: "워치로 보낸 운동 보여줘" },
  ] },
  { title: "몸 변화", items: [
    { tool: "log_body_measurement", title: "체중·인바디 기록", summary: "체중, 골격근량, 체지방을 기록해요. 인바디 사진도 돼요.", prompt: "체중 기록하고 싶어" },
    { tool: "get_body_history", title: "체중 추이", summary: "체중 그래프를 보고 손가락으로 날짜별 값을 확인해요.", prompt: "최근 체중 보여줘" },
    { tool: "get_health_history", title: "걸음·수면", summary: "건강 앱에서 동기화한 걸음 수, 수면, 체중을 봐요.", prompt: "최근 일주일 걸음 수 보여줘" },
    { tool: "link_health", title: "건강 앱 연결", summary: "앱이나 단축어가 애플 건강·헬스 커넥트 데이터를 보낼 수 있게 연결 코드를 받아요. 새 코드를 받으면 예전 코드는 모든 기기에서 멈추니, 필요할 때 채팅에서 직접 요청하세요.", prompt: null },
  ] },
  { title: "도움", items: [
    { tool: "submit_inquiry", title: "문의하기", summary: "불편한 점이나 바라는 기능을 남겨요.", prompt: "문의 남기고 싶어" },
  ] },
];
