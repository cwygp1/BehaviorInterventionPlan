import { useEffect, useMemo, useState } from 'react';
import FoldCard from '../ui/FoldCard';
import { protocolFor, protocolProgress, answerOf } from '../../lib/utils/visualProtocol';

// 🔎 그래프 읽기 점검 — 그래프를 눈으로 읽을 때 차례로 확인할 문항(mds/65, 점수 없는 점검표 판).
//   문항·자동 판정은 lib/utils/visualProtocol.js. 답은 이 기기에만 저장한다(학생·설계·행동·지표마다 따로).
//   기준변경·교대중재처럼 이 틀이 맞지 않는 설계면 아무것도 그리지 않는다.
export default function VisualCheckCard({ studentId, design, sorted, metric, metricLabel, behaviorLabel, panels, forceOpen }) {
  const protocol = useMemo(() => protocolFor(design, sorted, metric, panels), [design, sorted, metric, panels]);
  const storeKey = `kb_va_${studentId || 0}_${design}_${behaviorLabel || ''}_${metric}`;
  const [answers, setAnswers] = useState({});
  useEffect(() => {
    try { setAnswers(JSON.parse(localStorage.getItem(storeKey) || '{}') || {}); } catch (_e) { setAnswers({}); }
  }, [storeKey]);
  if (!protocol) return null;

  function pick(id, v) {
    setAnswers((cur) => {
      const next = { ...cur };
      if (next[id] === v) delete next[id]; else next[id] = v; // 같은 답을 다시 누르면 지움
      try { localStorage.setItem(storeKey, JSON.stringify(next)); } catch (_e) { /* 사생활 모드 등 */ }
      return next;
    });
  }
  function clearAll() {
    setAnswers({});
    try { localStorage.removeItem(storeKey); } catch (_e) { /* noop */ }
  }

  const prog = protocolProgress(protocol, answers);
  const summary = `${prog.total}문항 중 ${prog.answered}개 답함`;
  const btn = (on, tone) => ({
    minWidth: 64, minHeight: 44, padding: '0 12px', borderRadius: 8, cursor: 'pointer', fontWeight: 700, fontSize: '.84rem',
    border: `1.5px solid ${on ? tone : 'var(--line, #d0d5dd)'}`, background: on ? tone : '#fff', color: on ? '#fff' : 'var(--text, #222)',
  });

  return (
    <FoldCard id="ev-va" tourAnchor="ev-va" title="🔎 그래프 읽기 점검" summary={summary} storageKey="kb_fold_ev_va" forceOpen={forceOpen}>
      <div style={{ fontSize: '.8rem', color: 'var(--sub)', lineHeight: 1.6, marginBottom: 8 }}>
        위 그래프를 보면서 차례로 답해 보세요. 숫자로 정해지는 문항은 <strong>자동</strong>으로 채워지고, 나머지는 눈으로 보고 골라요.
        {' '}지금 보는 것: <strong>{metricLabel}</strong>{behaviorLabel ? <> · <strong>{behaviorLabel}</strong></> : null}
      </div>
      {protocol.note && (
        <div style={{ fontSize: '.8rem', background: '#fff8e1', border: '1px solid #ffe08a', borderRadius: 8, padding: '8px 10px', marginBottom: 10, lineHeight: 1.6 }}>
          {protocol.note}
        </div>
      )}
      {protocol.groups.map((g, gi) => (
        <div key={g.title} style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 700, fontSize: '.86rem', margin: '4px 0 6px', color: 'var(--pri-d)' }}>{gi + 1}. {g.title}</div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {g.items.map((it) => {
              const a = answerOf(it, answers);
              return (
                <li key={it.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 0', borderTop: '1px solid var(--line, #eee)' }}>
                  <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                    <div style={{ fontSize: '.84rem', lineHeight: 1.55 }}>{it.label}</div>
                    {(it.auto?.basis || it.hint) && (
                      <div style={{ fontSize: '.76rem', color: 'var(--muted)', marginTop: 2 }}>{it.auto ? it.auto.basis : it.hint}</div>
                    )}
                  </div>
                  {it.auto ? (
                    <span style={{ fontSize: '.8rem', fontWeight: 700, background: '#f1f3f5', borderRadius: 8, padding: '10px 12px', whiteSpace: 'nowrap' }}>
                      자동 · {it.auto.answer === 'Y' ? '예' : '아니오'}
                    </span>
                  ) : it.pending ? (
                    <span style={{ fontSize: '.8rem', color: 'var(--muted)', padding: '10px 12px' }}>아직</span>
                  ) : (
                    <div role="group" aria-label={it.label} style={{ display: 'flex', gap: 6 }}>
                      <button type="button" aria-pressed={a === 'Y'} style={btn(a === 'Y', '#12b886')} onClick={() => pick(it.id, 'Y')}>예</button>
                      <button type="button" aria-pressed={a === 'N'} style={btn(a === 'N', '#868e96')} onClick={() => pick(it.id, 'N')}>아니오</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div style={{ fontSize: '.84rem', background: 'var(--pri-l, #eef2ff)', borderRadius: 8, padding: '10px 12px', lineHeight: 1.7 }}>
        <strong>{summary}</strong>
        {prog.keyTotal > 0 && <> · 흐름이 예측과 달라진 자리 <strong>{prog.keyYes}번</strong> / {prog.keyTotal}번</>}
        {prog.warn > 0 && <> · <span style={{ color: 'var(--err, #e03131)' }}>중재 전에 먼저 변한 층 {prog.warn}곳 — 다른 까닭이 있는지 살펴보세요</span></>}
        <div style={{ fontSize: '.76rem', color: 'var(--muted)' }}>
          답은 이 기기에만 저장돼요. 자료가 늘면 답을 다시 확인해 주세요.
          {' '}<button type="button" onClick={clearAll} style={{ border: 0, background: 'none', color: 'var(--pri-d)', textDecoration: 'underline', cursor: 'pointer', fontSize: '.76rem', minHeight: 44, padding: '0 6px' }}>답 모두 지우기</button>
        </div>
      </div>
      <div style={{ fontSize: '.72rem', color: 'var(--muted)', marginTop: 6 }}>
        문항 틀 참고: Wolfe, Barton, &amp; Meadan — 단일대상연구 시각 분석 프로토콜. 글은 우리 말로 다시 썼고, 원 도구의 점수는 넣지 않았어요.
      </div>
    </FoldCard>
  );
}
