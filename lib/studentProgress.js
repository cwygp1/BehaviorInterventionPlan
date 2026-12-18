// 학생별 진행 요약 줄 — "이 학생은 화면마다 어디까지 해 뒀나"를 한 줄로 (1218 현장 제보: 탭마다 뭘 넣어 뒀는지 선생님이 외워야 함).
//   재료는 화면이 이미 들고 있는 두 가지뿐(추가 API 호출 없음):
//     data = 학생 전체 자료(StudentContext curStuData — 저장 즉시 바뀜): 관찰·이유 찾기·중재 계획·행동 데이터
//     dash = 현황판 응답의 그 학생 칸(/api/dashboard stu[id] — 60초 캐시, 지금 학급·학기 기준): 출발점 분석·IEP 목표
//   둘 중 없는 쪽에 기대는 항목은 빼고 돌려준다(틀린 '아직 없음'을 보이지 않게).
//   ⚠ React·DB 없는 순수 함수(node --test, lib/utils/__tests__/studentProgress.test.js).

// 중재 계획에서 '적었다'로 치는 칸 — components/ui/StepNav.jsx tier3DoneMap과 같은 목록.
export const BIP_KEYS = ['alt', 'fct', 'crit', 'prev', 'teach', 'reinf', 'resp'];
const QABF_TOTAL = 25;

/** 'YYYY-MM-DD…' → '12/15'. 못 읽으면 ''. */
export function shortDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  return m ? `${Number(m[2])}/${Number(m[3])}` : '';
}

function lastDate(rows) {
  let max = '';
  (rows || []).forEach((r) => {
    const d = String((r && r.date) || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > max) max = d;
  });
  return max;
}

const countText = (n, last) => `${n}건` + (shortDate(last) ? ` · 마지막 ${shortDate(last)}` : '');

/**
 * @param {object} p
 * @param {object|null} p.data  학생 전체 자료(abc·mon·qabf·bip)
 * @param {object|null} p.dash  현황판 응답의 이 학생 칸(startpointDone·iepGoals·iepDrafts)
 * @returns {Array<{key:string, page:string, name:string, state:'done'|'doing'|'none', text:string}>}
 *   state: done=해 둠 · doing=하다 만 것 · none=아직 없음.  page는 기존 화면 id(lib/tiers.js PAGE_META).
 */
export function studentProgress({ data, dash }) {
  const out = [];
  if (dash) {
    out.push({
      key: 'startpoint', page: 'startpoint', name: '출발점 분석',
      state: dash.startpointDone ? 'done' : 'none',
      text: dash.startpointDone ? '적어 둠' : '아직 없음',
    });
    const goals = dash.iepGoals || 0;
    const drafts = dash.iepDrafts || 0;
    out.push({
      key: 'iep', page: 'iep', name: 'IEP 목표',
      state: goals > 0 ? 'done' : drafts > 0 ? 'doing' : 'none',
      text: goals > 0 ? `${goals}개` + (drafts > 0 ? ` · 초안 ${drafts}개` : '') : drafts > 0 ? `초안 ${drafts}개` : '아직 없음',
    });
  }
  if (data) {
    const abc = (data.abc || []).length;
    out.push({
      key: 'observe', page: 'observe', name: '관찰 기록',
      state: abc > 0 ? 'done' : 'none',
      text: abc > 0 ? countText(abc, lastDate(data.abc)) : '아직 없음',
    });
    const answered = (data.qabf || []).filter((v) => v >= 0).length;
    out.push({
      key: 'qabf', page: 'qabf', name: '이유 찾기',
      state: answered >= QABF_TOTAL ? 'done' : answered > 0 ? 'doing' : 'none',
      text: answered >= QABF_TOTAL ? '다 답함' : answered > 0 ? `${QABF_TOTAL}문항 중 ${answered}개 답함` : '아직 없음',
    });
    const bip = data.bip || {};
    const filled = BIP_KEYS.filter((k) => String(bip[k] || '').trim()).length;
    out.push({
      key: 'bip', page: 'bip', name: '중재 계획',
      state: filled >= BIP_KEYS.length ? 'done' : filled > 0 ? 'doing' : 'none',
      text: filled >= BIP_KEYS.length ? '다 적음' : filled > 0 ? `${BIP_KEYS.length}칸 중 ${filled}칸 적음` : '아직 없음',
    });
    const mon = (data.mon || []).length;
    out.push({
      key: 'monitor', page: 'monitor', name: '행동 데이터',
      state: mon > 0 ? 'done' : 'none',
      text: mon > 0 ? countText(mon, lastDate(data.mon)) : '아직 없음',
    });
  }
  return out;
}

export const STATE_MARK = { done: '✓', doing: '…', none: '○' };
export const STATE_WORD = { done: '해 둠', doing: '하다 만 것', none: '아직 없음' };
