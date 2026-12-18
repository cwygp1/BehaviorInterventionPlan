import { test } from 'node:test';
import assert from 'node:assert/strict';
import { studentProgress, shortDate } from '../../studentProgress.js';
import { routeLabel, parseHash } from '../../routes.js';
import { captureResume, writeLast, readResume, clearResume, agoText, GAP_MS, lastKey } from '../../lastPlace.js';

const by = (items) => Object.fromEntries(items.map((i) => [i.key, i]));

test('진행 요약: 자료가 없으면 항목도 없다', () => {
  assert.deepEqual(studentProgress({ data: null, dash: null }), []);
});

test('진행 요약: 학생 자료만 있으면 네 항목, 현황판 칸이 오면 여섯', () => {
  const data = { abc: [], mon: [], qabf: new Array(25).fill(-1), bip: {} };
  assert.deepEqual(studentProgress({ data, dash: null }).map((i) => i.key), ['observe', 'qabf', 'bip', 'monitor']);
  assert.equal(studentProgress({ data, dash: {} }).length, 6);
  assert.ok(studentProgress({ data, dash: {} }).every((i) => i.state === 'none' && i.text === '아직 없음'));
});

test('진행 요약: 건수·마지막 날짜·하다 만 것', () => {
  const qabf = new Array(25).fill(-1); qabf[0] = 2; qabf[3] = 0;
  const it = by(studentProgress({
    data: {
      abc: [{ date: '2026-12-03' }, { date: '2026-12-15' }, { date: '' }],
      mon: [{ date: '2026-11-30' }],
      qabf,
      bip: { alt: '손 들기', prev: ' ', teach: '연습' },
    },
    dash: { startpointDone: true, iepGoals: 3, iepDrafts: 1 },
  }));
  assert.equal(it.observe.text, '3건 · 마지막 12/15');
  assert.equal(it.monitor.text, '1건 · 마지막 11/30');
  assert.deepEqual([it.qabf.state, it.qabf.text], ['doing', '25문항 중 2개 답함']);
  assert.deepEqual([it.bip.state, it.bip.text], ['doing', '7칸 중 2칸 적음']);
  assert.deepEqual([it.startpoint.state, it.iep.state, it.iep.text], ['done', 'done', '3개 · 초안 1개']);
});

test('진행 요약: 다 한 것·초안만 있는 IEP', () => {
  const it = by(studentProgress({
    data: { abc: [], mon: [], qabf: new Array(25).fill(1), bip: { alt: 'a', fct: 'a', crit: 'a', prev: 'a', teach: 'a', reinf: 'a', resp: 'a' } },
    dash: { iepGoals: 0, iepDrafts: 2 },
  }));
  assert.equal(it.qabf.state, 'done');
  assert.equal(it.bip.state, 'done');
  assert.deepEqual([it.iep.state, it.iep.text], ['doing', '초안 2개']);
  assert.equal(shortDate('엉뚱'), '');
});

function store() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('하던 곳: 홈은 적지 않고, 방금 쓰던 화면은 지난번이 아니다', () => {
  const local = store(); const session = store(); const uid = 7; const t0 = 1_000_000_000_000;
  writeLast({ local, uid, page: 'home', now: t0 });
  assert.equal(local.getItem(lastKey(uid)), null);
  writeLast({ local, uid, page: 'bip', stuId: 3, stuCode: 'A학생', now: t0 });
  captureResume({ local, session, uid, now: t0 + GAP_MS - 1 });
  assert.equal(readResume({ session, uid }), null);
  captureResume({ local, session, uid, now: t0 + GAP_MS + 1 });
  assert.deepEqual(readResume({ session, uid }), { page: 'bip', stuId: 3, stuCode: 'A학생', at: t0 });
  // 그 뒤 다른 화면을 봐도 이 탭의 '이어 할 곳'은 그대로, 닫으면 사라진다.
  writeLast({ local, uid, page: 'iep', now: t0 + GAP_MS + 2 });
  captureResume({ local, session, uid, now: t0 + GAP_MS + 3 });
  assert.equal(readResume({ session, uid }).page, 'bip');
  clearResume({ session, uid });
  assert.equal(readResume({ session, uid }), null);
  // 다른 선생님 것은 읽지 않는다.
  captureResume({ local, session, uid: 8, now: t0 + GAP_MS * 5 });
  assert.equal(readResume({ session, uid: 8 }), null);
});

test('하던 곳: 깨진 값·얼마 전 문구', () => {
  const local = store(); const session = store();
  local.setItem(lastKey(1), '{깨짐');
  captureResume({ local, session, uid: 1 });
  assert.equal(readResume({ session, uid: 1 }), null);
  const now = 10_000_000_000;
  assert.equal(agoText(now - 15 * 60000, now), '15분 전');
  assert.equal(agoText(now - 5 * 3600000, now), '5시간 전');
  assert.equal(agoText(now - 30 * 3600000, now), '어제');
  assert.equal(agoText(now - 4 * 86400000, now), '4일 전');
});

test('하던 곳: 새 디자인은 주소·자리 이름도 적고, 오늘 화면은 적지 않는다', () => {
  const local = store(); const session = store(); const uid = 3; const t0 = 2_000_000_000_000;
  writeLast({ local, uid, page: 'home', hash: '#today', now: t0 });
  assert.equal(local.getItem(lastKey(uid)), null);
  // 옛 화면 id가 없는 자리(학생 수첩 문서 탭)도 주소가 있으면 적는다.
  writeLast({ local, uid, page: '', hash: '#student/5/docs', label: '문서', stuId: 5, stuCode: 'B학생', now: t0 });
  captureResume({ local, session, uid, now: t0 + GAP_MS + 1 });
  assert.deepEqual(readResume({ session, uid }), { page: '', stuId: 5, stuCode: 'B학생', at: t0, hash: '#student/5/docs', label: '문서' });
  writeLast({ local, uid, now: t0 });
  assert.equal(JSON.parse(local.getItem(lastKey(uid))).hash, '#student/5/docs');
});

test('자리 이름: 학생 수첩·우리 반·옛 화면 한 장·모음 화면', () => {
  assert.equal(routeLabel(parseHash('#student/5/plan?sub=bip')), '이유·계획 › 중재 계획 (BIP)');
  assert.equal(routeLabel(parseHash('#student/5/iep')), '개별화교육(IEP)');
  assert.equal(routeLabel(parseHash('#class/cico')), '우리 반 › 매일 점검표');
  assert.equal(routeLabel(parseHash('#class/status?sub=dash3')), '우리 반 › 우리 반 현황 › 한 학생 집중 (T3)');
  assert.equal(routeLabel(parseHash('#today/calendar')), '기록 달력');
  assert.equal(routeLabel(parseHash('#docs')), '문서·자료');
  assert.equal(routeLabel(parseHash('#today')), '');
});
