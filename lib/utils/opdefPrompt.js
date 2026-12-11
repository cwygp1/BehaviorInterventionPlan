// 조작적 정의 도우미 — 지시문(프롬프트)과 답 다듬기 단일 출처 (1211 현장 제보: "두루뭉술하다").
// 예전 지시는 "죽은 사람 검사" 한 가지뿐이라 문장만 조금 구체적으로 바뀐 답이 나왔다.
// 응용행동분석 교재가 공통으로 드는 세 기준(객관성·명확성·완전성)과
// 해당하는 예/아닌 예, 시작·끝, 재는 방법을 지시에 넣고, 그 학생의 ABC 기록을 근거로 준다.
// 화면: components/modals/DeadMansModal.jsx · ABC 초안: components/pages/ObservePage.jsx

import { normalizeAIText } from './aiText.js';

/** 두 곳(도우미 창·ABC 초안)이 함께 쓰는 작성 기준. */
export const OPDEF_RULES = [
  '[조작적 정의의 세 기준]',
  '1. 객관성 — 눈으로 보거나 귀로 들을 수 있는 움직임·말소리만 쓴다. 마음·의도·성격을 짐작하는 말(화가 나서, 일부러, 반항적으로, 산만하게, 공격적으로, 방해한다, 떼쓴다)은 쓰지 않는다.',
  '2. 명확성 — 그 학생을 처음 보는 사람이 읽어도 같은 행동을 가려낼 수 있게, 몸의 어느 부분으로 무엇을 어떻게 하는지 쓴다. "자주, 심하게, 부적절하게" 같은 말 대신 거리·시간·소리 크기처럼 눈에 보이는 기준을 쓴다.',
  '3. 완전성 — 어디까지가 이 행동이고 어디부터는 아닌지 경계를 밝힌다. 한 번으로 세는 시작과 끝을 알 수 있어야 한다.',
  '[그 밖의 규칙]',
  '- "~하지 않는다" 꼴은 쓰지 않는다(죽은 사람도 할 수 있는 것은 행동이 아니다). 학생이 실제로 하는 움직임으로 쓴다.',
  '- 한 정의에는 한 가지 행동만 담는다. 모양이 다른 동작을 "~하거나, ~하거나"로 늘어놓지 않는다. 여러 모습에 공통인 움직임 하나로 묶을 수 있으면 그것으로 쓰고, 묶을 수 없으면 가장 잦은 한 가지만 쓴다.',
  '- 행동이 일어나는 까닭(관심을 끌려고, 하기 싫어서)은 정의에 넣지 않는다.',
].join('\n');

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

/**
 * 도우미 창 지시문.
 * @param {string} input 교사가 적은 행동 표현(모호해도 됨)
 * @param {{abc?: Array<{a?:string,b?:string,c?:string,time?:string}>, level?: string}} ctx
 */
export function buildOpdefHelperPrompt(input, ctx = {}) {
  const abcs = (ctx.abc || []).filter((r) => r && String(r.b || '').trim()).slice(0, 10);
  return [
    '/no_think',
    '너는 특수교육 현장의 행동지원을 돕는 행동분석 전문가다. 교사가 적은 행동 표현을, 담임·보조인력 누가 세어도 횟수가 같게 나오는 "조작적 정의"로 고쳐 쓴다.',
    '',
    OPDEF_RULES,
    '- 교사가 적은 표현과 아래 관찰 기록에 있는 모습만 근거로 쓴다. 기록에 없는 행동을 지어내지 않는다.',
    '- 정의에 꼭 필요한 기준(몇 초 이상, 얼마나 큰 소리 등)을 기록에서 알 수 없으면, 가장 무난한 값을 넣되 그 값을 questions에 "~로 적었는데 맞나요?" 꼴로 되묻는다.',
    '- 교사가 적은 표현이 여러 행동을 가리킬 수 있으면, 관찰 기록에 가장 자주 나온 한 가지를 골라 정의하고 나머지는 questions에 "~도 따로 정의할까요?" 꼴로 적는다.',
    '- 해당하지 않는 예에는 헷갈리기 쉬운 경계를 적는다(허락을 받고 한 것, 기준에 못 미치는 것, 모양은 비슷하지만 다른 것). 관찰 기록의 행동(B)에 적힌 모습이나 누가 봐도 상관없는 모습은 적지 않는다.',
    '- 교사가 적은 표현이 "~하지 않는다" 꼴이면 problems에 죽은 사람 검사에 걸린다고 적는다.',
    '- 모든 문장은 "~한다"로 끝낸다("~합니다", "~하는 행동"으로 끝내지 않는다). 질문만 "~인가요?"로 쓴다.',
    '- 소리 크기는 데시벨 같은 숫자 대신 "옆 모둠에서도 들리는 크기"처럼 교실에서 바로 가릴 수 있는 기준으로 쓴다.',
    '- 쉬운 우리말로 쓴다. 한자·영어·전문 용어를 쓰지 않는다. 학생 이름 대신 "학생"이라고 쓴다.',
    '',
    ...(ctx.level ? [`[학교급] ${ctx.level}`] : []),
    abcs.length
      ? '[이 학생의 관찰 기록 — 상황(A) / 행동(B) / 결과(C)]\n' + abcs.map((r) => `- A: ${clip(r.a, 80)} / B: ${clip(r.b, 100)} / C: ${clip(r.c, 80)}`).join('\n')
      : '[이 학생의 관찰 기록] 없음 — 교사가 적은 표현만으로 쓰고, 모르는 것은 questions에 묻는다.',
    '',
    `[교사가 적은 표현] "${clip(input, 300)}"`,
    '',
    '[출력] 아래 JSON만 출력한다. 설명·머리말을 붙이지 않는다.',
    '{',
    '  "problems": ["교사가 적은 표현이 세 기준 가운데 무엇에 걸리는지, 어느 낱말 때문인지 1~3개. 이미 잘 쓴 표현이면 빈 배열"],',
    '  "opdef": "조작적 정의 1~2문장. \'~한다\'로 끝낸다",',
    '  "examples": ["이 정의에 해당하는 구체적인 모습 2~3개"],',
    '  "nonexamples": ["비슷해 보이지만 세지 않는 모습 2~3개"],',
    '  "onset_offset": "한 번으로 세는 기준 — 언제 시작으로 보고 언제 끝난 것으로 보는지 한 문장",',
    '  "measure": {"type": "횟수 | 지속시간 | 지연시간 | 강도 | 기회당 비율 가운데 하나", "how": "언제, 무엇으로, 어떻게 세거나 재는지 한 문장", "why": "이 방법을 고른 까닭 한 문장"},',
    '  "questions": ["교사에게 확인할 것 0~3개"]',
    '}',
  ].join('\n');
}

const strList = (v, max) => (Array.isArray(v) ? v : (v ? [v] : []))
  .map((x) => str(x)).filter(Boolean).slice(0, max);
const str = (x) => normalizeAIText(String(x == null ? '' : x)).trim();

/** AI가 준 JSON을 화면이 믿고 쓸 수 있는 모양으로 다듬는다. 정의가 없으면 null. */
export function normalizeOpdefResult(j) {
  if (!j || typeof j !== 'object') return null;
  const opdef = str(j.opdef);
  if (!opdef) return null;
  const m = (j.measure && typeof j.measure === 'object') ? j.measure : {};
  return {
    problems: strList(j.problems, 3),
    opdef,
    examples: strList(j.examples, 4),
    nonexamples: strList(j.nonexamples, 4),
    onsetOffset: str(j.onset_offset || j.onsetOffset),
    measure: {
      type: str(m.type).split('|')[0].trim(),
      how: str(m.how),
      why: str(m.why),
    },
    questions: strList(j.questions, 3),
  };
}

/** 정의 칸에 넣을 글. withExamples면 해당하는 예·아닌 예·세는 기준을 덧붙인다. */
export function opdefApplyText(r, withExamples) {
  if (!r) return '';
  if (!withExamples) return r.opdef;
  const lines = [r.opdef];
  if (r.examples.length) lines.push('해당하는 예: ' + r.examples.join(' / '));
  if (r.nonexamples.length) lines.push('해당하지 않는 예: ' + r.nonexamples.join(' / '));
  if (r.onsetOffset) lines.push('한 번으로 세는 기준: ' + r.onsetOffset);
  return lines.join('\n');
}
