// #81: the guidebook card's content. test/guide.test.js checks that every tool and feature is here exactly once,
// that a write tool's `try` asks rather than states values (no digits, so one tap never saves made-up data),
// and that destructive ones (and any with a stated `noTry` reason) have no one-tap `try` sentence.
export const GUIDE = [
  { group: "시작", items: [
    { tool: "get_profile", title: "프로필", what: "성별·나이·키·체중과 하루 목표를 한 카드에서 보고 채워요.", try: "내 프로필 보여줘" },
    { tool: "set_profile", title: "프로필 수정", what: "활동량이나 목표(감량·유지·증량)가 바뀌면 말로 고쳐요.", try: "활동량이랑 목표 바꾸고 싶어" },
    { tool: "calc_macros", title: "하루 목표 칼로리", what: "프로필과 최근 체중으로 칼로리와 탄단지를 계산해요.", try: "내 하루 목표 칼로리랑 탄단지 계산해줘" },
    { tool: "get_today", title: "오늘 한눈에", what: "오늘 먹은 것, 남은 칼로리, 지난번 운동을 보고 운동 모드로 세트를 기록해요.", try: "오늘 뭐 해?" },
  ] },
  { group: "몸 기록", items: [
    { tool: "log_body_measurement", title: "체중·체성분 기록", what: "체중, 체지방률, 골격근량을 날짜와 함께 남겨요.", try: "오늘 체중 기록하고 싶어" },
    { tool: "get_body_history", title: "체중 추이", what: "기간별 체중 변화를 차트로 보고, 손가락으로 날짜를 짚어 봐요.", try: "최근 3달 체중 변화 보여줘" },
  ] },
  { group: "식단", items: [
    { tool: "search_food", title: "음식 칼로리 찾기", what: "식약처 DB에서 한국 음식의 칼로리와 영양성분을 찾아요.", try: "김치찌개 1인분 칼로리 알려줘" },
    { tool: "log_meal", title: "식사 기록", what: "먹은 것을 말하면 칼로리를 계산해 남기고, 오늘 남은 양을 보여 줘요.", try: "먹은 거 기록하고 싶어" },
    { tool: "get_meal_log", title: "식단 돌아보기", what: "날짜별로 먹은 것과 하루 합계를 봐요.", try: "이번 주 식단 기록 보여줘" },
  ] },
  { group: "운동", items: [
    { tool: "log_sets", title: "근력 세트 기록", what: "종목, 무게, 횟수를 말하면 그대로 남겨요.", try: "오늘 한 운동 세트 기록할래" },
    { tool: "get_set_history", title: "세트 기록과 다음 무게", what: "종목별 기록을 보고 다음에 들 무게를 정해요.", try: "벤치프레스 기록 보고 다음 무게 추천해줘" },
    { tool: "save_plan", title: "플랜 저장", what: "같이 짠 운동·식단 플랜을 저장해 두고 이어 가요.", try: "나한테 맞는 운동 플랜 같이 짜자" },
    { tool: "get_current_plan", title: "지금 플랜 보기", what: "저장한 운동·식단 플랜을 다시 꺼내 봐요.", try: "내 운동 플랜 보여줘" },
    { tool: "get_workout_history", title: "운동 기록 (동기화)", what: "Apple Health·Health Connect에서 온 러닝, 사이클, 헬스 기록을 봐요.", try: "이번 달 운동 기록 보여줘" },
  ] },
  { group: "건강 연동", items: [
    // no try: a new token stops the old one on every device, so it should never be one tap
    { tool: "link_health", title: "건강 앱 연결", what: "iPhone·갤럭시의 걸음, 체중, 수면을 자동으로 받는 연결 코드를 받아요. 새로 받으면 예전 코드는 멈춰요.", noTry: "revokes the previous token" },
    { tool: "get_health_history", title: "걸음·수면", what: "동기화된 걸음 수, 수면 시간, 체중을 날짜별로 봐요.", try: "지난주 걸음 수랑 수면 보여줘" },
  ] },
  { group: "문의", items: [
    { tool: "submit_inquiry", title: "문의 남기기", what: "버그나 원하는 기능을 남기면 접수 번호를 알려 줘요.", try: "pt-chris에 문의 남기고 싶어" },
  ] },
  { group: "데이터 관리", items: [
    { tool: "delete_body_measurement", title: "체중 기록 지우기", what: "잘못 넣은 체중 기록을 채팅으로 말해 지워요." },
    { tool: "delete_sets", title: "세트 기록 지우기", what: "날짜와 종목을 말하면 그날 그 종목 기록을 지워요." },
    { tool: "delete_my_data", title: "내 데이터 전부 삭제", what: "모든 기록과 계정을 지우고 연결을 끊어요. 되돌릴 수 없어요." },
  ] },
];
