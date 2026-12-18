// '지난번 하던 곳' 기억 — 마지막으로 본 화면·학생을 이 기기에 선생님별로 적어 두고, 다음에 들어왔을 때 홈에서 이어 하게 한다
//   (1218 현장 제보). 서버에 저장하지 않는다(localStorage, 키에 사용자 id — 학교 공용 PC 고려, StudentContext kb_ctx와 같은 방식).
//   · 적기: 화면이 바뀔 때마다 kb_last_{uid} = { page, stuId, stuCode, at } (+ 새 디자인은 hash·label).
//     page = 기존 화면 id(lib/tiers.js), hash = 새 디자인 주소(#student/3/plan…), label = 그 자리 이름. 두 디자인이 서로의 기록을 읽을 수 있게 page를 같이 적는다.
//   · '지난번'으로 치는 기준: 마지막 기록이 GAP_MS(10분)보다 오래됐을 때 들어오면 그 기록을 이 탭의 '이어 할 곳'으로 잡아 둔다
//     (sessionStorage kb_resume_{uid}). 방금 전까지 쓰던 화면은 '지난번'이 아니므로 새로고침·잠깐 홈에 들른 것으로는 바뀌지 않는다.
//   ⚠ 저장소 접근은 인자로 받아 순수 함수로 둔다(node --test, lib/utils/__tests__/studentProgress.test.js).

export const GAP_MS = 10 * 60 * 1000;
export const lastKey = (uid) => `kb_last_${uid}`;
export const resumeKey = (uid) => `kb_resume_${uid}`;

function readJson(store, key) {
  try { return JSON.parse(store.getItem(key) || 'null'); } catch (_e) { return null; }
}
function writeJson(store, key, v) {
  try { if (v == null) store.removeItem(key); else store.setItem(key, JSON.stringify(v)); } catch (_e) { /* 못 써도 화면은 그대로 */ }
}

const valid = (v) => !!v && typeof v.at === 'number' && ((typeof v.page === 'string' && !!v.page) || (typeof v.hash === 'string' && !!v.hash));

/** 들어왔을 때 한 번 — 오래된 마지막 기록이 있으면 '이어 할 곳'으로 잡아 둔다. */
export function captureResume({ local, session, uid, now = Date.now() }) {
  const last = readJson(local, lastKey(uid));
  if (valid(last) && now - last.at > GAP_MS) writeJson(session, resumeKey(uid), last);
}

/** 화면이 바뀔 때 — 홈은 '하던 곳'이 아니므로 적지 않는다. */
export function writeLast({ local, uid, page = '', hash = '', label = '', stuId = null, stuCode = '', now = Date.now() }) {
  if (page === 'home' || (!page && !hash)) return;
  const v = { page: page || '', stuId: stuId || null, stuCode: stuCode || '', at: now };
  if (hash) { v.hash = hash; v.label = label || ''; }
  writeJson(local, lastKey(uid), v);
}

export function readResume({ session, uid }) {
  const v = readJson(session, resumeKey(uid));
  return valid(v) ? v : null;
}

export function clearResume({ session, uid }) {
  writeJson(session, resumeKey(uid), null);
}

/** '어제', '3일 전', '2시간 전' — 띠 문구용. */
export function agoText(at, now = Date.now()) {
  const min = Math.floor((now - at) / 60000);
  if (min < 60) return `${Math.max(min, 1)}분 전`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}시간 전`;
  const day = Math.floor(hr / 24);
  return day === 1 ? '어제' : `${day}일 전`;
}
