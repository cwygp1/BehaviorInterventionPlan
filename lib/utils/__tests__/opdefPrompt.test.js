import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOpdefHelperPrompt, normalizeOpdefResult, opdefApplyText, OPDEF_RULES } from '../opdefPrompt.js';

test('지시문: 세 기준·교사 표현·관찰 기록(행동이 적힌 것만, 10건까지)이 들어간다', () => {
  const abc = Array.from({ length: 12 }, (_, i) => ({ a: `상황${i}`, b: `행동${i}`, c: `결과${i}` }));
  abc.unshift({ a: '빈 행동', b: ' ', c: '' });
  const p = buildOpdefHelperPrompt('수업을 방해한다', { abc, level: '초등학교' });
  assert.ok(p.includes(OPDEF_RULES));
  for (const w of ['객관성', '명확성', '완전성', '"수업을 방해한다"', '[학교급] 초등학교', '"nonexamples"', '"onset_offset"']) assert.ok(p.includes(w), w);
  assert.ok(p.includes('B: 행동9') && !p.includes('행동10') && !p.includes('빈 행동'));
});

test('지시문: 관찰 기록이 없으면 없다고 밝히고 되묻게 한다', () => {
  const p = buildOpdefHelperPrompt('공격적이다');
  assert.ok(p.includes('[이 학생의 관찰 기록] 없음'));
  assert.ok(!p.includes('[학교급]'));
});

test('답 다듬기: 정의가 없으면 null, 글이 하나만 와도 배열로, 숫자와 단위 사이 띄어쓰기 정리', () => {
  assert.equal(normalizeOpdefResult(null), null);
  assert.equal(normalizeOpdefResult({ opdef: '  ' }), null);
  const r = normalizeOpdefResult({
    opdef: ' 옆 모둠에서도 들리는 크기로 교사를 3 회 이상 부른다 ', problems: '모호함', examples: ['가', '', '나'],
    nonexamples: null, onset_offset: '첫 말소리부터 5 초 동안 조용할 때까지', measure: { type: '횟수 | 지속시간', how: '수업 40 분 동안 센다' },
  });
  assert.equal(r.opdef, '옆 모둠에서도 들리는 크기로 교사를 3회 이상 부른다');
  assert.deepEqual(r.problems, ['모호함']);
  assert.deepEqual(r.examples, ['가', '나']);
  assert.deepEqual(r.nonexamples, []);
  assert.equal(r.onsetOffset, '첫 말소리부터 5초 동안 조용할 때까지');
  assert.deepEqual(r.measure, { type: '횟수', how: '수업 40분 동안 센다', why: '' });
  assert.deepEqual(r.questions, []);
});

test('정의 칸에 넣을 글: 정의만 / 예·아닌 예·세는 기준까지', () => {
  const r = normalizeOpdefResult({ opdef: '정의한다', examples: ['가', '나'], nonexamples: ['다'], onset_offset: '시작과 끝' });
  assert.equal(opdefApplyText(r, false), '정의한다');
  assert.equal(opdefApplyText(r, true), '정의한다\n해당하는 예: 가 / 나\n해당하지 않는 예: 다\n한 번으로 세는 기준: 시작과 끝');
  assert.equal(opdefApplyText(null, true), '');
});
