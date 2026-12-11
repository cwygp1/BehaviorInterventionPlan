import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protocolFor, protocolProgress, overlapCheck, answerOf } from '../visualProtocol.js';
import { mblPanels, mblConfig, sortByDate } from '../scedChart.js';

const day = (n) => `2026-09-${String(n).padStart(2, '0')}`;
const recs = (spec) => { let d = 0; return spec.flatMap(([phase, vals]) => vals.map((freq) => ({ date: day(++d), phase, freq }))); };
const ids = (p) => p.groups.flatMap((g) => g.items.map((it) => it.id));

test('겹침: 줄이기 목표는 기초선 최저점과 같거나 높은 점을 센다', () => {
  // 안내 문서 예: 11개 중 4개가 선과 같거나 나쁨 → 36% → 아니오
  const o = overlapCheck([5, 6, 7], [5, 6, 7, 5, 1, 2, 3, 1, 2, 3, 4], false);
  assert.deepEqual([o.over, o.n, o.pct, o.answer], [4, 11, 36, 'N']);
  assert.equal(overlapCheck([5, 6, 7], [1, 2, 3], false).answer, 'Y');
  // 정확히 30%는 '미만'이 아니다
  assert.equal(overlapCheck([5], [5, 5, 5, 1, 1, 1, 1, 1, 1, 1], false).answer, 'N');
  // 늘리기 목표는 최고점과 같거나 낮은 점
  assert.equal(overlapCheck([1, 2, 3], [4, 5, 3], true).over, 1);
  assert.equal(overlapCheck([], [1], false), null);
});

test('ABAB 4구간: 15문항, 원 도구와 같은 순서', () => {
  const sorted = recs([['A', [8, 9, 8]], ['B', [4, 3, 3, 2]], ['A', [7, 8, 8]], ['B', [3, 2, 2]]]);
  const p = protocolFor('ABAB', sorted, 'freq');
  assert.equal(p.total, 15);
  assert.equal(p.note, '');
  assert.deepEqual(ids(p), [
    'A1.stab', 'B1.stab', 'A1-B1.contrast', 'A1-B1.immed', 'A1-B1.overlap',
    'A2.stab', 'B1-A2.contrast', 'B1-A2.immed', 'B1-A2.overlap', 'A1-A2.consist',
    'B2.stab', 'A2-B2.contrast', 'A2-B2.immed', 'A2-B2.overlap', 'B1-B2.consist',
  ]);
  const items = p.groups.flatMap((g) => g.items);
  const byId = Object.fromEntries(items.map((it) => [it.id, it]));
  assert.equal(byId['A1-B1.overlap'].auto.answer, 'Y');
  // 철회 자리는 방향이 반대 — 중재 최고점(4)보다 높은 점만 겹치지 않음
  assert.equal(byId['B1-A2.overlap'].auto.answer, 'Y');
  assert.match(byId['A1-B1.immed'].hint, /끝 3점 평균 8\.3 → 첫 3점 평균 3\.3/);
  assert.equal(byId['A1.stab'].auto, null);
});

test('자료 3개 미만 구간은 안정성 자동 아니오', () => {
  const p = protocolFor('AB', recs([['A', [8, 9]], ['B', [4, 3, 3]]]), 'freq');
  const a1 = p.groups[0].items[0];
  assert.equal(a1.auto.answer, 'N');
  assert.match(p.note, /AB 설계는/);
  assert.equal(p.total, 5);
});

test('구간이 하나뿐이면 안정성만, 기록이 없거나 다른 설계면 null', () => {
  assert.equal(protocolFor('AB', recs([['A', [1, 2, 3]]]), 'freq').total, 1);
  assert.equal(protocolFor('AB', [], 'freq'), null);
  assert.equal(protocolFor('CC', recs([['A', [1]], ['B', [1]]]), 'freq'), null);
  assert.equal(protocolFor('ATD', recs([['A', [1]], ['B', [1]]]), 'freq'), null);
});

test('늘리기 지표(대체행동)는 겹침 방향이 반대', () => {
  const sorted = recs([['A', [1, 2, 1]], ['B', [4, 5, 6]]]).map((r) => ({ ...r, alt_freq: r.freq }));
  const p = protocolFor('AB', sorted, 'alt_freq');
  assert.equal(p.groups[0].items.find((it) => it.type === 'overlap').auto.answer, 'Y');
});

test('중다기초선 3층: 시차 자동 판정, 아직 기초선인 층은 중재 문항 없음', () => {
  const mon = [];
  const add = (beh, n, phase, freq) => mon.push({ date: day(n), beh, phase, freq });
  for (let n = 1; n <= 10; n++) {
    add('가', n, n >= 4 ? 'B' : 'A', n >= 4 ? 2 : 8);
    add('나', n, n >= 8 ? 'B' : 'A', n >= 8 ? 2 : 7);
    add('다', n, 'A', 6);
  }
  const cfg = mblConfig({ MBL: { dimension: 'behavior' } });
  const sorted = sortByDate(mon);
  const p = protocolFor('MBL', sorted, 'freq', mblPanels(sorted, cfg, 'freq'));
  assert.equal(p.groups.length, 3);
  const [g1, g2, g3] = p.groups;
  assert.deepEqual(g1.items.map((it) => it.type), ['stability', 'stability', 'contrast', 'immediacy', 'overlap']);
  assert.deepEqual(g2.items.map((it) => it.type), ['stability', 'vertical', 'stagger', 'stability', 'contrast', 'immediacy', 'overlap', 'consistency']);
  assert.equal(g2.items[2].auto.answer, 'Y');
  assert.match(g2.items[2].auto.basis, /4회기 차이/);
  assert.deepEqual(g3.items.map((it) => it.type), ['stability', 'vertical', 'stagger']);
  assert.equal(g3.items[2].pending, true);
  assert.match(g3.title, /아직 기초선/);
});

test('진행 상황: 자동 문항 포함, 핵심 예 수와 살펴볼 점', () => {
  const p = protocolFor('ABAB', recs([['A', [8, 9, 8]], ['B', [4, 3, 3]], ['A', [7, 8, 8]], ['B', [3, 2, 2]]]), 'freq');
  const s0 = protocolProgress(p, {});
  assert.deepEqual([s0.total, s0.answered, s0.keyTotal, s0.keyYes], [15, 3, 3, 0]);
  const s1 = protocolProgress(p, { 'A1-B1.contrast': 'Y', 'B1-A2.contrast': 'N', 'A1-B1.overlap': 'N' });
  assert.deepEqual([s1.answered, s1.keyYes], [5, 1]);
  // 자동 문항은 교사 답으로 덮이지 않는다
  assert.equal(answerOf(p.groups[0].items.find((it) => it.type === 'overlap'), { 'A1-B1.overlap': 'N' }), 'Y');
});
