import { useEffect, useState } from 'react';
import Modal from '../ui/Modal';
import { useLLM } from '../../contexts/LLMContext';
import { useToast } from '../../contexts/ToastContext';
import { useStudents } from '../../contexts/StudentContext';
import AIActionBar from '../ui/AIActionBar';
import { saveBIP as apiSaveBIP } from '../../lib/api/students';
import { levelLabel } from '../../lib/schoolLevel';
import { parseLooseJSON } from '../../lib/utils/looseJson';
import { findHanja } from '../../lib/utils/aiText';
import { buildOpdefHelperPrompt, normalizeOpdefResult, opdefApplyText } from '../../lib/utils/opdefPrompt';

// 조작적 정의 도우미 — 모호한 행동 표현을 세 기준(객관성·명확성·완전성)에 맞춰 고쳐 쓴다.
// 1211 현장 제보("두루뭉술하다"): 지시가 '죽은 사람 검사' 한 가지뿐이고 학생 자료도 안 넘어가
//   문장만 조금 바뀐 답이 나왔다. → 지시문을 lib/utils/opdefPrompt.js로 옮겨 기준·예/아닌 예·
//   시작과 끝·재는 방법을 받고, 그 학생의 ABC 기록을 근거로 주며, 결과를 정의 칸에 바로 넣는다.
// onApply(text)를 넘기면 부모의 정의 칸에 넣고(관찰 화면 — 자동 저장), 없으면 여기서 바로 저장한다.

const box = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', marginTop: 10 };
const head = { fontWeight: 700, fontSize: '.84rem', marginBottom: 4 };
const list = { margin: 0, paddingLeft: 18, fontSize: '.86rem', lineHeight: 1.7 };

export default function DeadMansModal({ open, onClose, onApply }) {
  const { callDetailed, status } = useLLM();
  const toast = useToast();
  const { curStu, curStuId, curStuData, updateStudentData } = useStudents();
  const [input, setInput] = useState('');
  const [result, setResult] = useState(null); // normalizeOpdefResult 모양
  const [draft, setDraft] = useState('');     // 교사가 고칠 수 있는 정의 문장
  const [raw, setRaw] = useState('');         // 틀에 맞지 않게 온 답(그대로 보여 줌)
  const [withExamples, setWithExamples] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [busy, setBusy] = useState(false);

  const abc = curStuData?.abc || [];
  const abcN = abc.filter((r) => String(r?.b || '').trim()).slice(0, 10).length;
  const saved = String(curStuData?.bip?.opdef || '').trim();
  const prompt = input.trim() ? buildOpdefHelperPrompt(input.trim(), { abc, level: levelLabel(curStu?.level) || '' }) : '';

  // 열 때 칸이 비어 있으면 지금 적어 둔 정의를 불러온다(다듬기부터 시작).
  useEffect(() => {
    if (open && !input.trim() && saved) setInput(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function runAI() {
    if (!input.trim()) { toast('고쳐 쓸 행동 표현을 적어 주세요.'); return; }
    if (status !== 'on') { toast('AI가 지금 꺼져 있어요. 직접 쓰기는 그대로 돼요 — 연결은 관리자에게 알려 주세요.'); return; }
    setBusy(true); setResult(null); setRaw('');
    try {
      // 한 번 쓰고 오래 남는 글이라 품질 모델(기본 tier)로 부른다 — 빠른 모델은 여러 행동을 한 문장에 늘어놓았다(1211 실측).
      const r = await callDetailed(prompt, { temperature: 0.3, max_tokens: 1500, label: '조작적 정의 도우미' });
      const out = (r.content && r.content.trim()) ? r.content : (r.reasoning || '');
      let norm = null;
      try { norm = normalizeOpdefResult(parseLooseJSON(out)); } catch (_e) { /* 아래에서 원문 표시 */ }
      if (norm) { setResult(norm); setDraft(norm.opdef); }
      else if (out.trim()) setRaw(out.trim());
      else toast('답을 받지 못했어요. 다시 눌러 주세요.');
    } catch (e) {
      toast('AI 호출 실패: ' + e.message);
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    const text = opdefApplyText({ ...result, opdef: draft.trim() }, withExamples).trim();
    if (!text) { toast('넣을 정의가 비어 있어요.'); return; }
    if (saved && saved !== text && !window.confirm('정의 칸에 이미 적어 둔 글이 있어요. 이 정의로 바꿀까요?\n\n지금 글: ' + saved)) return;
    try {
      if (onApply) onApply(text);
      else {
        await apiSaveBIP(curStuId, { opdef: text });
        updateStudentData(curStuId, (cur) => ({ ...cur, bip: { ...(cur.bip || {}), opdef: text } }));
      }
      toast('표적행동 정의 칸에 넣었어요.');
      onClose?.();
    } catch (e) {
      toast('저장 실패: ' + e.message);
    }
  }

  const hanja = result ? findHanja([draft, ...result.examples, ...result.nonexamples, result.onsetOffset, result.measure.how].join(' ')) : [];

  return (
    <Modal open={open} onClose={onClose} maxWidth={680}>
      <h3>🪄 조작적 정의 도우미</h3>
      <p style={{ fontSize: '.84rem', color: 'var(--sub)', margin: '6px 0 10px', lineHeight: 1.6 }}>
        “수업을 방해한다”처럼 떠오르는 대로 적으면, 누가 세어도 횟수가 같게 나오는 정의로 고쳐 써 드려요.
      </p>
      <ul style={{ ...list, fontSize: '.8rem', color: 'var(--sub)', marginBottom: 12 }}>
        <li><strong>객관성</strong> — 눈으로 보고 귀로 들을 수 있는 움직임만 (마음·의도 짐작은 빼요)</li>
        <li><strong>명확성</strong> — 처음 보는 사람도 같은 행동을 가려낼 수 있게</li>
        <li><strong>완전성</strong> — 어디까지가 이 행동인지, 한 번의 시작과 끝</li>
        <li>“~하지 않는다”는 행동이 아니에요(죽은 사람 검사) — 실제로 하는 움직임으로 적어요</li>
      </ul>
      <div className="form-group">
        <label className="form-label" htmlFor="opdef-helper-input">행동 표현</label>
        <textarea
          id="opdef-helper-input"
          className="form-textarea"
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="예: 수업을 방해한다 / 친구를 괴롭힌다 / 과제를 하지 않는다"
        />
        <div style={{ fontSize: '.78rem', color: 'var(--muted)', marginTop: 4 }}>
          {curStuId
            ? (abcN > 0
              ? `이 학생의 ABC 관찰 기록 ${abcN}건을 함께 보고 써요.`
              : 'ABC 관찰 기록이 아직 없어 적은 표현만으로 써요. 기록이 쌓이면 그 학생의 실제 모습에 맞춰 써 드려요.')
            : '학생을 고르면 그 학생의 ABC 관찰 기록을 함께 보고 써요.'}
        </div>
      </div>
      <AIActionBar
        prompt={prompt}
        onCallAI={runAI}
        busy={busy}
        callLabel={result || raw ? '🤖 다시 쓰기' : '🤖 정의로 고쳐 쓰기'}
        disabled={!input.trim()}
      />

      {busy && <div style={{ ...box, color: 'var(--muted)', fontSize: '.88rem' }}>AI가 쓰고 있어요… (길면 1분쯤 걸려요)</div>}

      {result && !busy && (
        <div style={{ marginTop: 14, background: 'var(--pri-soft)', border: '1px solid var(--pri-l)', borderRadius: 8, padding: 14 }}>
          {result.problems.length > 0 && (
            <div style={{ ...box, marginTop: 0 }}>
              <div style={head}>🔎 적은 표현에서 걸리는 곳</div>
              <ul style={list}>{result.problems.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </div>
          )}
          <div style={box}>
            <label style={{ ...head, display: 'block' }} htmlFor="opdef-helper-draft">✏️ 조작적 정의 <span style={{ fontWeight: 400, fontSize: '.74rem', color: 'var(--muted)' }}>· 여기서 바로 고칠 수 있어요</span></label>
            <textarea id="opdef-helper-draft" className="form-textarea" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} />
          </div>
          {(result.examples.length > 0 || result.nonexamples.length > 0) && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
              {result.examples.length > 0 && (
                <div style={box}>
                  <div style={head}>⭕ 해당하는 예 <span style={{ fontWeight: 400, color: 'var(--muted)' }}>(세어요)</span></div>
                  <ul style={list}>{result.examples.map((t, i) => <li key={i}>{t}</li>)}</ul>
                </div>
              )}
              {result.nonexamples.length > 0 && (
                <div style={box}>
                  <div style={head}>❌ 해당하지 않는 예 <span style={{ fontWeight: 400, color: 'var(--muted)' }}>(세지 않아요)</span></div>
                  <ul style={list}>{result.nonexamples.map((t, i) => <li key={i}>{t}</li>)}</ul>
                </div>
              )}
            </div>
          )}
          {result.onsetOffset && (
            <div style={box}>
              <div style={head}>⏱ 한 번으로 세는 기준</div>
              <div style={{ fontSize: '.86rem', lineHeight: 1.7 }}>{result.onsetOffset}</div>
            </div>
          )}
          {(result.measure.type || result.measure.how) && (
            <div style={box}>
              <div style={head}>📏 재는 방법{result.measure.type ? ` — ${result.measure.type}` : ''}</div>
              <div style={{ fontSize: '.86rem', lineHeight: 1.7 }}>{result.measure.how}</div>
              {result.measure.why && <div style={{ fontSize: '.8rem', color: 'var(--sub)', marginTop: 2 }}>까닭: {result.measure.why}</div>}
            </div>
          )}
          {result.questions.length > 0 && (
            <div style={{ ...box, background: '#fff8e6', borderColor: '#f3c47b' }}>
              <div style={head}>❓ 선생님이 확인해 주세요</div>
              <ul style={list}>{result.questions.map((t, i) => <li key={i}>{t}</li>)}</ul>
              <div style={{ fontSize: '.78rem', color: 'var(--sub)', marginTop: 4 }}>AI가 어림으로 넣은 기준이에요. 맞지 않으면 위 정의를 고치거나, 행동 표현에 덧붙여 적고 다시 써 보세요.</div>
            </div>
          )}
          {hanja.length > 0 && (
            <div style={{ ...box, background: '#fff3d9', borderColor: '#f3c47b', fontSize: '.82rem', color: '#a76200' }}>
              ⚠ 답에 한자가 섞였어요({hanja.join(', ')}). 넣기 전에 고쳐 주세요.
            </div>
          )}
          {curStuId && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
              <label style={{ fontSize: '.82rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={withExamples} onChange={(e) => setWithExamples(e.target.checked)} />
                해당하는 예·아닌 예·세는 기준도 함께 넣기
              </label>
              <button className="btn btn-pri" onClick={apply} disabled={!draft.trim()}>표적행동 정의 칸에 넣기</button>
            </div>
          )}
        </div>
      )}

      {raw && !busy && (
        <div style={box}>
          <div style={head}>🤖 AI 응답 <span style={{ fontWeight: 400, fontSize: '.74rem', color: 'var(--muted)' }}>· 틀에 맞지 않게 와서 그대로 보여 드려요. 다시 눌러 보세요.</span></div>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit', fontSize: '.84rem', lineHeight: 1.6, margin: 0 }}>{raw}</pre>
        </div>
      )}

      {(result || raw) && !busy && (
        <>
          <button className="btn btn-ghost btn-sm" style={{ marginTop: 10 }} onClick={() => setShowPrompt((v) => !v)}>
            {showPrompt ? '▲ 프롬프트 숨기기' : '▼ 사용한 프롬프트 보기'}
          </button>
          {showPrompt && (
            <pre style={{ marginTop: 8, background: 'var(--surface2)', padding: 12, borderRadius: 6, fontSize: '.8rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit', lineHeight: 1.6, maxHeight: 240, overflow: 'auto' }}>{prompt}</pre>
          )}
          <p style={{ fontSize: '.78rem', color: 'var(--muted)', marginTop: 10, lineHeight: 1.6 }}>
            ※ AI 결과는 참고용이며, 검토·수정 후 사용하세요. 최종 책임은 교사에게 귀속됩니다.
          </p>
        </>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
        <button className="btn btn-ghost" onClick={onClose}>닫기</button>
      </div>
    </Modal>
  );
}
