// 그래프 읽기 점검표 — 결과 평가 그래프를 눈으로 읽을 때 차례로 확인할 문항을 만든다(순수 함수). mds/65.
//   틀(안정성·단계 대비·즉시성·중첩·일관성·수직 분석·시차 도입)은 Wolfe, Barton, & Meadan의
//   단일대상연구 시각 분석 프로토콜을 참고했다. 문항 글은 우리 말로 다시 썼고, 원 도구의 점수는 넣지 않았다
//   (사용 허락·배점 원문 확인 전 — mds/65 §8).
//   자동으로 답하는 것: 자료 3개 미만(안정성 '아니오'), 중첩 30% 미만 여부, 층 사이 시차 2회기 이상 여부.
//   나머지는 교사가 그래프를 보고 답한다. 옆에 참고 숫자(hint)만 붙인다.
import { METRICS, metricValue, phaseRuns } from './scedChart.js';
import { stageLabel } from '../scedDesigns.js';

export const OVERLAP_LIMIT = 0.3; // 겹치는 자료가 이 비율 미만이면 '예'
export const MIN_POINTS = 3; // 한 구간에 필요한 최소 자료 수
export const MIN_STAGGER = 2; // 층 사이 중재 시작 간격(회기)

const round1 = (v) => Math.round(v * 10) / 10;
const mean = (arr) => (arr.length ? round1(arr.reduce((a, b) => a + b, 0) / arr.length) : null);

// 겹침 — 앞 구간의 가장 좋은 값에서 가로선을 긋고, 뒤 구간에서 그 선과 같거나 나쁜 점을 센다(PND와 같은 규칙).
//   betterIsHigh: 뒤 구간에서 값이 올라가야 기대한 변화인가.
export function overlapCheck(prevVals, nextVals, betterIsHigh) {
  if (!prevVals.length || !nextVals.length) return null;
  const ext = betterIsHigh ? Math.max(...prevVals) : Math.min(...prevVals);
  const over = nextVals.filter((v) => (betterIsHigh ? v <= ext : v >= ext)).length;
  const ratio = over / nextVals.length;
  return { n: nextVals.length, over, pct: Math.round(ratio * 100), answer: ratio < OVERLAP_LIMIT ? 'Y' : 'N' };
}

function stabilityItem(id, name, vals) {
  const few = vals.length < MIN_POINTS;
  return {
    id, type: 'stability',
    label: `${name} 구간에 자료가 ${MIN_POINTS}개 이상 있고, 다음 점이 어디쯤일지 예측할 수 있나요?`,
    auto: few ? { answer: 'N', basis: `자료 ${vals.length}개 — ${MIN_POINTS}개가 안 돼요` } : null,
    hint: few ? '' : `자료 ${vals.length}개`,
  };
}
function contrastItem(id, prevName, nextName) {
  return {
    id, type: 'contrast', key: true,
    label: `${prevName} 구간의 흐름을 그대로 이어 그렸을 때, ${nextName} 구간의 자료가 그 예측과 다른가요?`,
    auto: null, hint: '높이·기울기·들쭉날쭉한 정도 중 하나라도 다르면 예',
  };
}
function immediacyItem(id, prevName, nextName, prevVals, nextVals) {
  const enough = prevVals.length >= MIN_POINTS && nextVals.length >= MIN_POINTS;
  return {
    id, type: 'immediacy',
    label: `${prevName} 구간 마지막 3~5점과 ${nextName} 구간 처음 3~5점 사이에 변화가 바로 나타났나요?`,
    auto: null,
    hint: enough ? `끝 3점 평균 ${mean(prevVals.slice(-3))} → 첫 3점 평균 ${mean(nextVals.slice(0, 3))}` : '자료가 3개씩 모이면 평균을 보여 드려요',
  };
}
function overlapItem(id, prevName, nextName, prevVals, nextVals, betterIsHigh) {
  const o = overlapCheck(prevVals, nextVals, betterIsHigh);
  return {
    id, type: 'overlap',
    label: `${nextName} 구간 자료 중 ${prevName} 구간과 겹치는 것이 30% 미만인가요?`,
    auto: o ? { answer: o.answer, basis: `겹침 ${o.pct}% (${o.n}개 중 ${o.over}개)` } : null,
    hint: o ? '' : '두 구간에 자료가 있어야 계산돼요',
  };
}
function consistencyItem(id, aName, bName, aVals, bVals) {
  const span = (v) => (v.length ? `평균 ${mean(v)}, ${Math.min(...v)}~${Math.max(...v)}` : '자료 없음');
  return {
    id, type: 'consistency',
    label: `${aName} 구간과 ${bName} 구간의 자료 모양이 비슷한가요?`,
    auto: null, hint: `${aName}: ${span(aVals)} · ${bName}: ${span(bVals)}`,
  };
}

// 구간 이름 붙이기 — A1 기초선 · B1 중재 · A2 중재 철회 · B2 중재 재개 …
function namedRuns(sorted, metric) {
  const seen = { A: 0, B: 0 };
  return phaseRuns(sorted).map((run) => {
    seen[run.phase] += 1;
    const short = `${run.phase}${seen[run.phase]}`;
    const vals = [];
    for (let i = run.start; i <= run.end; i++) { const v = metricValue(sorted[i], metric); if (v != null) vals.push(v); }
    return { ...run, short, name: `${stageLabel(run.phase, seen[run.phase])}(${short})`, vals };
  });
}

// AB·ABAB — 단계가 바뀐 자리마다 한 묶음.
function phaseGroups(sorted, metric) {
  const hib = !!METRICS[metric]?.higherIsBetter;
  const runs = namedRuns(sorted, metric);
  if (!runs.length) return [];
  if (runs.length === 1) return [{ title: runs[0].name, items: [stabilityItem(`${runs[0].short}.stab`, runs[0].name, runs[0].vals)] }];
  const groups = [];
  for (let i = 0; i + 1 < runs.length; i++) {
    const p = runs[i]; const n = runs[i + 1];
    const pair = `${p.short}-${n.short}`;
    // 중재로 들어가는 자리는 지표 방향 그대로, 중재를 빼는 자리는 반대 방향이 기대한 변화.
    const betterIsHigh = n.phase === 'B' ? hib : !hib;
    const items = [];
    if (i === 0) items.push(stabilityItem(`${p.short}.stab`, p.name, p.vals));
    items.push(stabilityItem(`${n.short}.stab`, n.name, n.vals));
    items.push(contrastItem(`${pair}.contrast`, p.name, n.name));
    items.push(immediacyItem(`${pair}.immed`, p.name, n.name, p.vals, n.vals));
    items.push(overlapItem(`${pair}.overlap`, p.name, n.name, p.vals, n.vals, betterIsHigh));
    if (i >= 1) { const same = runs[i - 1]; items.push(consistencyItem(`${same.short}-${n.short}.consist`, same.name, n.name, same.vals, n.vals)); }
    groups.push({ title: `${p.name} → ${n.name}`, items });
  }
  return groups;
}

// 중다기초선 — 층마다 한 묶음. 중재를 먼저 시작한 층부터.
function tierGroups(panels, metric) {
  const hib = !!METRICS[metric]?.higherIsBetter;
  const tiers = [...(panels?.tiers || [])].filter((t) => t.count > 0)
    .sort((a, b) => (a.boundary == null ? Infinity : a.boundary) - (b.boundary == null ? Infinity : b.boundary));
  const dates = panels?.dates || [];
  return tiers.map((t, k) => {
    const id = `t:${t.name}`;
    const base = `${t.name} 기초선`; const tx = `${t.name} 중재`;
    const started = t.boundary != null;
    const items = [stabilityItem(`${id}.aStab`, base, t.aVals)];
    const earlier = tiers.slice(0, k).filter((e) => e.boundary != null);
    if (earlier.length) {
      items.push({
        id: `${id}.vertical`, type: 'vertical', warn: true,
        label: `앞 층(${earlier.map((e) => e.name).join(', ')})에서 중재를 시작했을 때, 아직 기초선이던 ${t.name}의 자료가 달라졌나요?`,
        auto: null, hint: `앞 층 중재 시작 ${earlier.map((e) => `${e.name} ${(e.bStart || '').slice(5)}`).join(' · ')} — 달라졌다면 중재 말고 다른 까닭이 있을 수 있어요`,
      });
      const prev = earlier[earlier.length - 1];
      const gap = started ? t.boundary - prev.boundary : null;
      items.push({
        id: `${id}.stagger`, type: 'stagger',
        label: `${t.name}의 중재가 앞 층(${prev.name})보다 ${MIN_STAGGER}회기 이상 뒤에 시작됐나요?`,
        auto: started ? { answer: gap >= MIN_STAGGER ? 'Y' : 'N', basis: `${(prev.bStart || '').slice(5)} → ${(t.bStart || '').slice(5)} · ${gap}회기 차이` } : null,
        hint: started ? '' : '아직 중재 전이에요',
        pending: !started,
      });
    }
    if (started) {
      items.push(stabilityItem(`${id}.bStab`, tx, t.bVals));
      items.push(contrastItem(`${id}.contrast`, base, tx));
      items.push(immediacyItem(`${id}.immed`, base, tx, t.aVals, t.bVals));
      items.push(overlapItem(`${id}.overlap`, base, tx, t.aVals, t.bVals, hib));
      earlier.forEach((e) => items.push(consistencyItem(`c:${e.name}|${t.name}`, `${e.name} 중재`, tx, e.bVals, t.bVals)));
    }
    return { title: `${k + 1}층 · ${t.name}${started ? ` (중재 시작 ${(dates[t.boundary] || t.bStart || '').slice(5)})` : ' (아직 기초선)'}`, items };
  });
}

/**
 * 점검표 만들기.
 * @param {string} design  'AB'|'ABAB'|'MBL' (기준변경·교대중재는 null — 이 틀이 맞지 않음)
 * @param {Array}  sorted  그래프에 그린 기록(날짜순, 행동·기간 고른 뒤)
 * @param {string} metric  지표
 * @param {object} [panels] 중다기초선일 때 mblPanels 결과
 * @returns {null | { kind, groups: [{title, items}], total, note }}
 */
export function protocolFor(design, sorted, metric, panels) {
  if (design === 'MBL') {
    const groups = tierGroups(panels, metric);
    if (!groups.length) return null;
    return finish('MBL', groups, groups.length < 3 ? '층이 3개 이상이어야 중재 효과를 세 번 확인할 수 있어요.' : '');
  }
  if (design !== 'AB' && design !== 'ABAB') return null;
  const groups = phaseGroups(sorted || [], metric);
  if (!groups.length) return null;
  const changes = groups.filter((g) => g.items.some((it) => it.type === 'contrast')).length;
  const note = design === 'AB'
    ? 'AB 설계는 변화를 한 번만 볼 수 있어요. 중재 때문이라고 말하려면 반전(ABAB)이나 중다기초선처럼 세 번 확인하는 설계가 필요해요.'
    : changes < 3 ? `단계가 바뀐 자리가 ${changes}번이에요. 세 번(기초선→중재→철회→재개)이 모이면 중재 효과를 세 번 확인할 수 있어요.` : '';
  return finish(design, groups, note);
}
function finish(kind, groups, note) {
  const items = groups.flatMap((g) => g.items);
  return { kind, groups, total: items.length, note };
}

// 문항의 답 — 자동 문항은 계산 값, 나머지는 교사가 고른 값. 없으면 null.
export function answerOf(item, answers) {
  if (item.auto) return item.auto.answer;
  const a = answers && answers[item.id];
  return a === 'Y' || a === 'N' ? a : null;
}

// 진행 상황 + 핵심(단계 대비) '예' 수 + 살펴볼 점(수직 분석 '예'). 점수는 내지 않는다.
export function protocolProgress(protocol, answers) {
  const items = (protocol?.groups || []).flatMap((g) => g.items).filter((it) => !it.pending);
  const answered = items.filter((it) => answerOf(it, answers)).length;
  const key = items.filter((it) => it.key);
  const warn = items.filter((it) => it.warn && answerOf(it, answers) === 'Y').length;
  return { total: items.length, answered, keyTotal: key.length, keyYes: key.filter((it) => answerOf(it, answers) === 'Y').length, warn };
}
