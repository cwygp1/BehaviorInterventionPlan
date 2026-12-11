// AI 텍스트 생성기 — 엔진 + 도구 카탈로그.
// 설계 근거: GetGPT Studio 역설계(GetGPT_텍스트생성_접목설계.md).
//   도구(Tool) = { 입력 필드(타입) + {{변수}} 프롬프트 템플릿 + 출력형식 }.
//   GetGPT와의 차별점: 사용자 입력값뿐 아니라 "학생 컨텍스트"를 자동 주입한다.
//
// 이 파일은 순수 함수/데이터만 담는다(React 의존 없음). UI는 GeneratorPage.jsx.

import { qabfScores, QABF_SHORT_LABELS } from './qabf';
import { levelLabel } from './schoolLevel';
import { studentProfileParts } from './utils/splitNote';

// ---------------------------------------------------------------------------
// 1) 템플릿 치환 — 프롬프트 본문의 {{변수}}를 값으로 채운다.
//    GetGPT의 @변수 방식과 동일한 개념. 한글 키 안정성을 위해 {{ }} 토큰 사용.
// ---------------------------------------------------------------------------
export function fillTemplate(tpl, vars = {}) {
  return String(tpl || '').replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, key) => {
    const v = vars[String(key).trim()];
    return v == null ? '' : String(v);
  });
}

// ---------------------------------------------------------------------------
// 2) HWP/NEIS 안전 텍스트 정리 — GetGPT 워터마크 제거기 차용.
//    LLM이 남기는 보이지 않는 유니코드(제로폭·NNBSP 등)와 스마트 문장부호를
//    한글 문서에 그대로 붙여넣어도 깨지지 않도록 정규화한다.
// ---------------------------------------------------------------------------
export function cleanText(s) {
  if (!s) return '';
  return String(s)
    .replace(/[​‌‍⁠﻿]/g, '')   // 제로폭 문자 제거
    .replace(/[      ]/g, ' ') // 비분리/특수 공백 → 일반 공백
    .replace(/[‘’‛]/g, "'")              // 스마트 작은따옴표 → '
    .replace(/[“”]/g, '"')                    // 스마트 큰따옴표 → "
    .replace(/[–—]/g, '-')                    // en/em 대시 → 하이픈
    .replace(/[ \t]+\n/g, '\n')                         // 줄 끝 공백 제거
    .replace(/\n{3,}/g, '\n\n');                        // 과도한 빈 줄 정리
}

// 모델 출력에서 "- "/"• " 목록만 추려 배열로(평어 등 목록형 도구용).
export function parseLines(text) {
  if (!text) return [];
  return String(text)
    .split('\n')
    .map((l) => l.replace(/^\s*\d+[.)]\s*/, '').replace(/^\s*[-•·*]\s*/, '').trim())
    .filter((l) => l.length > 1 && !/^(결과|출력|예시|목록)\s*[:：]?$/.test(l));
}

// ---------------------------------------------------------------------------
// 3) 학생 컨텍스트 빌더 — curStu(학생 레코드) + curStuData(누적 기록)에서
//    비식별 컨텍스트 변수를 만든다. 값이 없으면 키를 만들지 않는다.
//    개인정보 원칙: 학생코드 외 식별정보는 절대 포함하지 않는다.
// ---------------------------------------------------------------------------
export function buildStudentContext(stu, data) {
  const ctx = {};
  if (!stu) return ctx;
  const put = (k, v) => { if (v != null && String(v).trim() !== '') ctx[k] = String(v).trim(); };

  put('학생코드', stu.code || stu.student_code);
  put('기능수준', levelLabel(stu.level)); // 1020: 라벨(중학교 등). 변수 이름은 템플릿 호환으로 유지
  put('장애유형', stu.disability);
  put('학생노트', stu.note);
  // 강점/어려움 분리 변수 — 분리 컬럼 우선, 없으면 note 규칙 분리.
  const parts = studentProfileParts(stu);
  put('학생강점', parts.strengths);
  put('학생어려움', parts.difficulties);

  if (data) {
    // QABF 추정 주요기능 + 심각도
    const resp = data.qabf;
    if (Array.isArray(resp) && resp.some((v) => v >= 0)) {
      const { func, sev } = qabfScores(resp);
      let top = 0;
      for (let i = 1; i < 5; i += 1) if (sev[i] > sev[top]) top = i;
      if (sev[top] > 0) {
        put('QABF주요기능', QABF_SHORT_LABELS[top]);
        put('QABF심각도', `${sev[top]}/15`);
        put('QABF요약', QABF_SHORT_LABELS.map((l, i) => `${l}(기능 ${func[i]}/5·심각도 ${sev[i]}/15)`).join(', '));
      }
    }
    // ABC 관찰 — 최근 3건 요약
    const abc = data.abc;
    if (Array.isArray(abc) && abc.length) {
      const line = abc.slice(-3).map((r) => {
        const a = r.antecedent ?? r.a ?? '-';
        const b = r.behavior ?? r.b ?? '-';
        const c = r.consequence ?? r.c ?? '-';
        return `선행:${a} → 행동:${b} → 결과:${c}`;
      }).join(' / ');
      put('ABC요약', line);
    }
    // BIP 대체행동
    const bip = data.bip;
    if (bip && (bip.alt || bip.fct)) put('대체행동', bip.alt || bip.fct);
  }
  return ctx;
}

// 컨텍스트 객체를 사람이 읽는 한 줄 요약으로(커스텀 도구·전송 미리보기용).
export function summarizeContext(ctx) {
  const order = ['학생코드', '장애유형', '기능수준', '학생강점', '학생어려움', 'QABF주요기능', 'QABF심각도', 'ABC요약', '대체행동', '학생노트'];
  return order.filter((k) => ctx[k]).map((k) => `${k}: ${ctx[k]}`).join('\n');
}

// ---------------------------------------------------------------------------
// 4) 최종 프롬프트 합성 — 도구 템플릿 + (폼 값 ∪ 학생 컨텍스트).
//    multiselect 값(배열)은 ", "로 join. '학생맥락' 특수변수는 컨텍스트 요약.
// ---------------------------------------------------------------------------
export function renderPrompt(tool, formValues = {}, ctx = {}) {
  const vars = {};
  Object.entries(formValues).forEach(([k, v]) => {
    vars[k] = Array.isArray(v) ? v.join(', ') : (v ?? '');
  });
  Object.entries(ctx).forEach(([k, v]) => { if (vars[k] == null || vars[k] === '') vars[k] = v; });
  vars['학생맥락'] = summarizeContext(ctx) || '(학생 미선택)';
  return fillTemplate(tool.template, vars);
}

// ---------------------------------------------------------------------------
// 5) 도구 카탈로그 — GetGPT의 "추천 템플릿" 대응. 코드로 시작(추후 DB/공유 확장).
//    field.type: 'text' | 'textarea' | 'select' | 'multiselect' | 'number'
//    output: 'list'(목록 카드) | 'text'(본문)
//    contextKeys: 학생 선택 시 자동 주입·표시할 컨텍스트 변수
// ---------------------------------------------------------------------------
// 모든 생성물에 공통으로 적용하는 표현 지침 — 쉬운 우리말, 영어·어려운 한자어 지양.
export const EXPRESSION_GUIDE =
  '표현 지침: ' +
  '① 일상에서 자주 쓰는 쉬운 우리말로 쓰고, 잘 안 쓰는 어려운 동사·표현은 피한다. ' +
  '② 영어 단어와 영어 약자를 쓰지 않는다(예: 모니터링→점검, 피드백→도움말/의견, 케이스→사례, 프로그램→활동, 매뉴얼→안내). ' +
  '③ 어려운 한자어는 쉬운 말로 바꾸고, 꼭 필요하면 괄호로 뜻을 덧붙인다(예: 제고→높임, 함양→기름, 도모→꾀함). ' +
  '④ 학생·보호자가 한 번에 이해할 수 있는 자연스러운 문장으로 쓴다.';

const SYS_BASE =
  '당신은 한국 특수교육 전문가이자 PBS(긍정적 행동지원) 컨설턴트입니다. ' +
  '학생 정보는 익명·비식별만 사용하며, 교사가 현장에서 바로 쓸 수 있게 구체적으로 작성합니다. ' +
  '생성물은 초안이며 최종 판단은 교사임을 전제로 합니다. ' +
  EXPRESSION_GUIDE;

export const GEN_TOOLS = [
  {
    id: 'pyeong',
    samples: [
      {
        label: '음악(단소)',
        values: {
          '성취기준': '[6음01-06] 바른 자세와 호흡으로 노래 부르거나 악기를 연주한다',
          '수행요약': '태·황·무·임·중의 운지법을 익혀 단소로 간단한 가락을 끝까지 연주함',
          '성취수준': '중(보통)',
          '생성개수': 12,
        },
      },
      {
        label: '체육(기본동작)',
        values: {
          '성취기준': '[6체02-03] 기본 움직임 기술을 활용하여 신체활동에 참여한다',
          '수행요약': '교사 시범을 보고 제자리에서 공 던지기·받기를 반복 연습함',
          '성취수준': '하(도움 필요)',
          '생성개수': 8,
        },
      },
    ],
    title: '교과 평어',
    desc: '성취기준+수행 요약 → 교과 세부능력 및 특기사항(세특, 명사형 종결)',
    icon: '✍',
    output: 'list',
    tier: 'fast', // 짧은 정형 문장 목록 — 빠른 모델로 충분.
    requiresStudent: false,
    contextKeys: ['기능수준'],
    fields: [
      { key: '성취기준', label: '성취기준', type: 'textarea', rows: 2, placeholder: '예: [6음01-06] 바른 자세와 호흡으로 노래 부르거나 …' },
      { key: '수행요약', label: '수행평가 설명 (학생 수행/활동)', type: 'textarea', rows: 3, placeholder: '예: 태·황·무·임·중의 운지법 익혀 연습하기' },
      { key: '성취수준', label: '성취 수준', type: 'select', options: ['미지정', '상(우수)', '중(보통)', '하(도움 필요)'], default: '미지정' },
      { key: '생성개수', label: '생성 개수', type: 'number', min: 3, max: 30, default: 12 },
    ],
    template:
      '학교생활기록부 "교과 세부능력 및 특기사항(평어)" 문장을 작성하세요.\n\n' +
      '[성취기준] {{성취기준}}\n[수행평가 설명] {{수행요약}}\n' +
      '[성취 수준] {{성취수준}}  [학생 기능수준] {{기능수준}}\n\n' +
      '규칙:\n1) 서로 다른 평어 문장을 {{생성개수}}개.\n' +
      '2) 각 문장은 "- "로 시작, 1~2문장.\n' +
      '3) 종결어미는 반드시 명사형("~함","~음","~됨"). ("~습니다/~한다" 금지)\n' +
      '4) 성취기준 핵심 행동과 수행 내용을 관찰 가능한 표현으로 구체화.\n' +
      '5) 실명·존댓말·점수/등급어 금지.\n\n결과는 "- " 목록만 출력(머리말 금지).',
  },
  {
    id: 'record',
    samples: [
      {
        label: '행특(자기조절)',
        values: {
          '기록유형': '행동특성 및 종합의견',
          '관찰요약': '학기 초에는 도움을 받아 자리에 앉았으나 점차 일과표를 보고 스스로 다음 활동을 준비함. 친구에게 먼저 인사하고 모둠 역할을 끝까지 수행함',
          '강조점': '자기조절과 또래관계의 성장',
          '분량': '보통',
        },
      },
      {
        label: '창체(동아리)',
        values: {
          '기록유형': '창의적 체험활동 특기사항',
          '활동영역': '동아리활동(텃밭 가꾸기)',
          '관찰요약': '매주 텃밭에 물을 주는 역할을 맡아 꾸준히 참여하고, 모종을 옮겨 심는 활동에 끝까지 집중함',
          '강조점': '책임감과 지속적 참여',
          '분량': '보통',
        },
      },
      {
        label: 'IEP 평가',
        values: {
          '기록유형': '개별화교육계획 평가 의견',
          '관찰요약': '1~5 수 세기 목표에서 학기 초 언어촉진이 필요했으나, 학기 말 독립 수행률이 80%로 향상됨',
          '강조점': '독립 수행의 향상과 다음 지도 방향',
          '분량': '보통',
        },
      },
    ],
    title: '생기부 종합 서술',
    desc: '행동특성 및 종합의견 · 창체 특기사항 · IEP 평가 의견(명사형 종결)',
    icon: '📒',
    output: 'text',
    tier: 'fast', // 정형 서술문 — 빠른 모델로 충분.
    requiresStudent: false,
    contextKeys: ['장애유형', '기능수준', '학생강점', '학생어려움', '학생노트'],
    fields: [
      { key: '기록유형', label: '기록 유형', type: 'select', options: ['행동특성 및 종합의견', '창의적 체험활동 특기사항', '개별화교육계획 평가 의견'], default: '행동특성 및 종합의견' },
      { key: '활동영역', label: '영역/교과 (창체일 때, 선택)', type: 'text', placeholder: '예: 동아리활동(텃밭 가꾸기) / 진로활동' },
      { key: '관찰요약', label: '관찰·수행 요약 (강점·활동·성장)', type: 'textarea', rows: 4, placeholder: '예: 모둠 활동에서 친구에게 먼저 인사하고 역할을 끝까지 수행함; 전이 상황에서 도움을 받아 다음 활동을 준비함' },
      { key: '강조점', label: '강조하고 싶은 점 (선택)', type: 'text', placeholder: '예: 자기조절의 성장, 또래관계 개선' },
      { key: '분량', label: '분량', type: 'select', options: ['짧게', '보통', '길게'], default: '보통' },
    ],
    template:
      '학교생활기록부 서술문을 작성하세요.\n\n' +
      '[기록 유형] {{기록유형}}\n[영역/교과] {{활동영역}}\n' +
      '[관찰·수행 요약] {{관찰요약}}\n[강조점] {{강조점}}\n' +
      '[학생] 장애유형 {{장애유형}} · 기능수준 {{기능수준}} · 강점 {{학생강점}} · 어려움 {{학생어려움}}\n[분량] {{분량}}\n\n' +
      '위 "기록 유형"에 해당하는 지침만 따르세요:\n' +
      '· 행동특성 및 종합의견: 한 학년 동안의 인성·행동·태도·관계·성장을 강점 중심으로 종합 서술. 변화/성장 과정을 드러낼 것.\n' +
      '· 창의적 체험활동 특기사항: 해당 활동에서의 참여 동기·역할·과정·성장을 구체적 사실로 서술.\n' +
      '· 개별화교육계획 평가 의견: IEP 목표 대비 달성 정도와 현행수준의 변화, 다음 지도 방향을 종합 평가로 서술.\n\n' +
      '공통 규칙:\n' +
      '1) 종결어미는 반드시 명사형("~함","~음","~됨")으로 끝낸다. ("~습니다/~한다" 금지)\n' +
      '2) 학생 실명·존댓말·점수/등급어 금지, 관찰 가능한 사실 중심.\n' +
      '3) 결함이 아니라 강점과 지원 요구로 해석하고, 긍정적·존중하는 어조.\n' +
      '4) {{분량}} 분량의 자연스러운 문단형 서술. 머리말 없이 본문만 출력.',
  },
  {
    id: 'bip',
    samples: [
      {
        label: '자리 이탈',
        values: {
          '표적행동': '수업 중 과제가 제시되면 자리를 이탈해 교실 뒤쪽을 돌아다님',
          '추가지침': '통합학급 상황 고려',
        },
      },
      {
        label: '전이 소음',
        values: {
          '표적행동': '쉬는 시간에서 수업으로 전이할 때 책상을 손바닥으로 반복해 두드리며 큰 소리를 냄',
          '추가지침': '또래 자극 최소화',
        },
      },
    ],
    title: 'BIP 행동중재계획 초안',
    desc: 'ABC·QABF를 반영한 대체행동·FCT·4전략 초안',
    icon: '📝',
    output: 'text',
    requiresStudent: true,
    contextKeys: ['장애유형', '기능수준', '학생강점', '학생어려움', 'QABF주요기능', 'QABF심각도', 'ABC요약', '학생노트'],
    fields: [
      { key: '표적행동', label: '표적 문제행동', type: 'textarea', rows: 2, placeholder: '관찰 가능한 사실로 기술 (예: 수업 중 자리 이탈 후 큰 소리)' },
      { key: '추가지침', label: '추가 지침 (선택)', type: 'text', placeholder: '예: 통합학급 상황 고려' },
    ],
    template:
      '아래 자료로 긍정적 행동지원(PBS) 기반 "행동중재계획(BIP)" 초안을 작성하세요.\n\n' +
      '[표적행동] {{표적행동}}\n[기능평가] 주요기능 {{QABF주요기능}} (심각도 {{QABF심각도}})\n' +
      '[QABF 상세] {{QABF요약}}\n[ABC 관찰] {{ABC요약}}\n' +
      '[학생] 장애유형 {{장애유형}} · 기능수준 {{기능수준}} · 강점 {{학생강점}} · 어려움 {{학생어려움}}\n[추가지침] {{추가지침}}\n\n' +
      '문제행동을 "결함"이 아니라 "지원 요구의 신호"로 해석할 것.\n' +
      '다음 섹션을 마크다운 소제목으로 출력:\n' +
      '1) 행동의 추정 기능 해석\n2) 대체행동(FCT) 및 성공기준\n' +
      '3) 예방 전략\n4) 교수 전략\n5) 강화 전략\n6) 반응 전략\n',
  },
  {
    id: 'family',
    samples: [
      {
        label: '손씻기 지도',
        values: {
          '수업내용': '손씻기 6단계를 그림카드와 함께 연습하고, 자리에 앉아 5분간 활동에 참여했어요',
          '가정활동': '식사 전 손씻기를 아이와 함께 해 주세요',
          '분량': '보통',
          '어조': '따뜻하게',
        },
      },
      {
        label: '마트 놀이',
        values: {
          '수업내용': '마트 놀이로 1,000원 이하 물건 고르기와 인사말 주고받기를 연습했습니다',
          '가정활동': '주말 장보기 때 물건 한 가지를 직접 고르게 해 주세요',
          '분량': '보통',
          '어조': '정중하게',
        },
      },
    ],
    title: '가정연계 통신문',
    desc: '오늘 지원 내용 → 따뜻한 보호자용 통신문',
    icon: '📬',
    output: 'text',
    tier: 'fast', // 추론 거의 없는 안내문 — 빠른 모델로 충분.
    requiresStudent: false,
    contextKeys: [],
    fields: [
      { key: '수업내용', label: '오늘 수업/지원 내용', type: 'textarea', rows: 3, placeholder: '예: 손씻기 6단계 연습, 자리에 앉아 활동 참여' },
      { key: '가정활동', label: '가정에서 이어갈 활동 (선택)', type: 'textarea', rows: 2, placeholder: '예: 식사 전 손씻기 함께 하기' },
      { key: '분량', label: '분량', type: 'select', options: ['짧게', '보통', '길게'], default: '보통' },
      { key: '어조', label: '어조', type: 'select', options: ['따뜻하게', '정중하게'], default: '따뜻하게' },
    ],
    template:
      '특수교사로서 보호자에게 보내는 "가정연계 통신문"을 작성하세요.\n\n' +
      '[오늘 지원 내용] {{수업내용}}\n[가정 연계 활동] {{가정활동}}\n' +
      '[분량] {{분량}}  [어조] {{어조}}\n\n' +
      '조건: 존댓말, {{어조}} 어조, 전문용어는 풀어쓰기, 학생 실명/개인정보 미포함, ' +
      '격려와 협력의 메시지로 마무리. 제목과 본문을 함께 작성.\n' +
      '분량 기준: 짧게=200자 안팎, 보통=400자 안팎, 길게=700자 안팎. 요청에 적힌 내용·숫자만 쓰고 새 일화·수치는 지어내지 않음.',
  },
  {
    id: 'iep-monthly',
    samples: [
      {
        label: '수 세기',
        values: {
          '학기목표': '교사의 언어촉진이 주어지면 1~5까지의 수를 독립적으로 세어 말한다',
          '평가초점': '1~5 수 세기의 독립 수행률',
          '지원수준': 'Tier 3',
          '평가방식': '양적(독립수행률)',
          '시작월': 3,
          '개월수': 5,
        },
      },
      {
        label: '일과 준비',
        values: {
          '학기목표': '교실 일과표를 보고 다음 활동을 스스로 찾아 준비한다',
          '평가초점': '전이 단계에서의 독립 수행 정도',
          '지원수준': 'Tier 2',
          '평가방식': '질적(서술)',
          '시작월': 3,
          '개월수': 4,
        },
      },
    ],
    title: 'IEP 월별 목표 분해',
    desc: '학기목표 → 월별 점증 목표(조건-행동-기준)',
    icon: '📋',
    output: 'text',
    requiresStudent: true,
    contextKeys: ['기능수준'],
    fields: [
      { key: '학기목표', label: '학기 목표', type: 'textarea', rows: 2, placeholder: '예: 교사의 언어촉진이 주어지면 1~5 수 세기를 독립적으로 수행한다' },
      { key: '평가초점', label: '평가초점 (선택)', type: 'textarea', rows: 2, placeholder: '성취기준 분석으로 도출한 평가 기준점' },
      { key: '지원수준', label: '지원체계', type: 'select', options: ['Tier 1', 'Tier 2', 'Tier 3'], default: 'Tier 3' },
      { key: '평가방식', label: '평가 방식', type: 'select', options: ['양적(독립수행률)', '질적(서술)'], default: '양적(독립수행률)' },
      { key: '시작월', label: '시작 월', type: 'number', min: 3, max: 12, default: 3 },
      { key: '개월수', label: '개월 수', type: 'number', min: 2, max: 6, default: 5 },
    ],
    template:
      '아래 학기 목표를 월별로 점증 분해하세요(작은 모듈 누적).\n\n' +
      '[학기목표] {{학기목표}}\n[평가초점] {{평가초점}}\n' +
      '[학생 기능수준] {{기능수준}}  [지원수준] {{지원수준}}  [평가방식] {{평가방식}}\n\n' +
      '{{시작월}}월부터 {{개월수}}개월간, 각 월마다 다음을 표로 출력:\n' +
      '| 월 | 월별 목표 | 조건-행동-기준 | 평가 방법 |\n' +
      '난이도가 매월 자연스럽게 상승하도록 구성. 표 아래에 한 줄 지도 메모 추가.',
  },
  {
    id: 'assessment',
    samples: [
      {
        label: '초등 수학',
        values: {
          '학년군': '초3~4',
          '교과': '수학',
          '성취기준': '받아올림이 없는 두 자리 수의 덧셈을 할 수 있다',
          '포함내용': '(두 자리)+(한 자리) 덧셈, 사탕·연필 개수 세기 같은 일상 상황 예시',
          '문항유형': ['선택형', '단답'],
          '문항수': 5,
          '난이도수정': '간소화',
          '접근성': ['큰 글씨', '쉬운 말'],
        },
      },
      {
        label: '중등 생활',
        values: {
          '학년군': '중학교',
          '교과': '일상생활 활동',
          '성취기준': '물건의 값을 보고 알맞은 돈을 낼 수 있다',
          '포함내용': '1,000원·5,000원 지폐 그림, 편의점 물건 가격표',
          '문항유형': ['짝짓기', '수행과제'],
          '문항수': 4,
          '난이도수정': '대체(기능적)',
          '접근성': ['픽토그램', '쉬운 말'],
        },
      },
    ],
    title: '평가 문항 · 활동지',
    desc: '성취기준+내용 → 수준별 문항/활동지(접근성 반영)',
    icon: '🧪',
    output: 'text',
    requiresStudent: false,
    contextKeys: ['기능수준'],
    fields: [
      { key: '학년군', label: '학년군', type: 'select', options: ['유치원', '초1~2', '초3~4', '초5~6', '중학교', '고등학교'], default: '초3~4' },
      { key: '교과', label: '교과/영역', type: 'text', placeholder: '예: 수학 / 일상생활 활동' },
      { key: '성취기준', label: '성취기준', type: 'textarea', rows: 2, placeholder: '성취기준 문장 또는 [코드]' },
      { key: '포함내용', label: '포함할 내용 (교과서 등 붙여넣기)', type: 'textarea', rows: 3, placeholder: '단원·핵심어휘·교과서 본문 등' },
      { key: '문항유형', label: '문항 유형', type: 'multiselect', options: ['선택형', 'OX', '짝짓기', '단답', '수행과제'], default: ['선택형'] },
      { key: '문항수', label: '문항 수', type: 'number', min: 3, max: 20, default: 5 },
      { key: '난이도수정', label: '난이도 수정', type: 'select', options: ['그대로', '간소화', '축소', '대체(기능적)'], default: '간소화' },
      { key: '접근성', label: '접근성 지원', type: 'multiselect', options: ['큰 글씨', '픽토그램', 'TTS 안내문', '쉬운 말'], default: ['쉬운 말'] },
    ],
    template:
      '{{학년군}} {{교과}} 특수교육용 평가 문항/활동지를 만드세요.\n\n' +
      '[성취기준] {{성취기준}}\n[포함 내용] {{포함내용}}\n' +
      '[학생 기능수준] {{기능수준}}\n' +
      '[문항 유형] {{문항유형}}  [문항 수] {{문항수}}\n' +
      '[난이도 수정] {{난이도수정}}  [접근성] {{접근성}}\n\n' +
      '각 문항에 정답과 간단한 채점 기준을 포함하고, 접근성 지원을 반영하세요. ' +
      '학생용 활동지 형식(마크다운)으로 출력하고, 맨 아래 "교사용 메모"를 덧붙이세요.',
  },
  {
    id: 'simplify',
    samples: [
      {
        label: '안내문(보호자)',
        values: {
          '원문': '현장체험학습 참가 동의서를 기한 내 제출하지 않을 경우 안전상의 사유로 참여가 제한될 수 있습니다.',
          '대상': '보호자용',
          '수준': '쉽게',
        },
      },
      {
        label: '안내문(학생)',
        values: {
          '원문': '다음 주 화요일에 우리 학교 운동장에서 가을 운동회가 열립니다. 편안한 옷차림과 운동화를 준비해 주세요.',
          '대상': '학생용',
          '수준': '아주 쉽게',
        },
      },
    ],
    title: '쉬운 말 풀어쓰기',
    desc: '어려운 글/안내문 → 학생·보호자가 이해하기 쉬운 말',
    icon: '🟢',
    output: 'text',
    tier: 'fast', // 기계적 재작성 — 빠른 모델로 충분.
    requiresStudent: false,
    contextKeys: [],
    fields: [
      { key: '원문', label: '원문', type: 'textarea', rows: 4, placeholder: '쉽게 바꿀 글/안내문을 붙여넣으세요' },
      { key: '대상', label: '대상 독자', type: 'select', options: ['학생용', '보호자용'], default: '학생용' },
      { key: '수준', label: '쉬운 정도', type: 'select', options: ['쉽게', '아주 쉽게'], default: '쉽게' },
    ],
    template:
      '다음 글을 {{대상}} {{수준}} 풀어 다시 쓰세요.\n\n[원문]\n{{원문}}\n\n' +
      '조건: 짧은 문장, 한 문장 한 가지 내용, 어려운 낱말은 쉬운 말로 바꾸고 필요하면 괄호로 뜻 설명. ' +
      '학생용이면 친근한 존중 어조.',
  },
  {
    id: 'custom',
    samples: [
      {
        label: '사회적 이야기',
        values: {
          '지시문': '자폐 학생을 위한 "차례 지키기" 사회적 이야기를 7문장으로 만들어줘',
          '맥락포함': '포함',
        },
      },
      {
        label: '시각적 안내',
        values: {
          '지시문': '쉬는 시간에 친구에게 먼저 인사하는 방법을 3단계로 알려주는 시각적 안내문 문구를 만들어줘',
          '맥락포함': '미포함',
        },
      },
    ],
    title: '자유 생성 (커스텀)',
    desc: '직접 지시문을 쓰고, 필요하면 학생 맥락을 붙여 생성',
    icon: '🛠',
    output: 'text',
    requiresStudent: false,
    contextKeys: ['장애유형', '기능수준', '학생강점', '학생어려움', 'QABF주요기능', 'ABC요약', '학생노트'],
    fields: [
      { key: '지시문', label: '무엇을 만들까요? (지시문)', type: 'textarea', rows: 4, placeholder: '예: 자폐 학생을 위한 "차례 지키기" 사회적 이야기를 7문장으로 만들어줘' },
      { key: '맥락포함', label: '선택한 학생 맥락', type: 'select', options: ['포함', '미포함'], default: '포함' },
    ],
    template:
      '{{지시문}}\n\n' +
      '※ 아래 학생 맥락을 반영하세요(미포함이면 무시):\n{{학생맥락}}',
  },
];

export function getTool(id) {
  return GEN_TOOLS.find((t) => t.id === id) || null;
}

// 다듬기(refine) 후속 프롬프트 — 이전 결과를 요청대로 수정.
export function buildRefinePrompt(prevOutput, instruction) {
  return (
    '아래 결과를 다음 요청에 맞게 다시 작성하세요. 형식은 유지하세요.\n\n' +
    `[수정 요청] ${instruction}\n\n[이전 결과]\n${prevOutput}`
  );
}

export const GEN_SYSTEM = SYS_BASE;
