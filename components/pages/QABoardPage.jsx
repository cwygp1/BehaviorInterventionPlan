import { useCallback, useEffect, useState } from 'react';
import MarkdownView from '../ui/MarkdownView';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { api } from '../../lib/api/client';

// 질문 게시판 — 사람 관리자가 답변하는 Q&A (mds/28 Part B).
// AI 즉답 페이지('PBS Q&A 전문가')와 별개. 목록/작성/상세를 한 화면에서 전환한다.
// 권한 표시는 UX일 뿐, 실제 검사는 /api/qa-board/* 서버가 담당.

const CATEGORIES = ['Tier1', 'Tier2', 'Tier3', 'IEP', '위기대응', '기타'];

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function StatusBadge({ status }) {
  const open = status === 'open';
  return (
    <span style={{
      display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: '.68rem', fontWeight: 700,
      background: open ? 'var(--warn)' : 'var(--ok)', color: '#fff', whiteSpace: 'nowrap',
    }}>
      {open ? '🕓 답변대기' : '✅ 답변완료'}
    </span>
  );
}

const metaStyle = { fontSize: '.75rem', color: 'var(--muted)' };

// ---- 관리자 질문 첨부(mds/67 2묶음) — 그림 4장·PDF 2개 ----
const FILE_MAX = { image: 4, pdf: 2 };
const PDF_MAX_BYTES = 20 * 1024 * 1024;
const CHUNK_BYTES = 3 * 1024 * 1024; // Vercel 이 한 번에 받는 크기(4.5MB) 아래로 나눠 올린다
const VIEW_MAX_BYTES = 4 * 1024 * 1024;
const IMG_MAX_SIDE = 1600;

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
    fr.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
    fr.readAsDataURL(blob);
  });
}
// 그림은 긴 변 1600px JPEG 로 줄여 보낸다(휴대폰 사진이 그대로 올라가 DB 를 채우지 않게).
function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, IMG_MAX_SIDE / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; // 투명 PNG 가 검게 나오지 않게
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('그림을 줄이지 못했습니다.'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('그림을 열지 못했습니다(HEIC 등은 JPG 로 바꿔 주세요).')); };
    img.src = url;
  });
}
function fmtSize(n) {
  return n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
}

function FileList({ files, onRemove }) {
  if (!files || files.length === 0) return null;
  return (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
      {files.map((f) => {
        // 답이 달려 지워진 첨부, 한 번에 못 내보내는 큰 파일은 이름만 보여 준다.
        const openable = !f.purged && f.size <= VIEW_MAX_BYTES;
        const Wrap = openable ? 'a' : 'div';
        const wrapProps = openable ? { href: `/api/qa-board/files/${f.id}`, target: '_blank', rel: 'noreferrer noopener' } : {};
        return (
        <div key={f.id} style={{ position: 'relative', border: '1px solid var(--border)', borderRadius: 10, padding: 6, background: 'var(--surface, #fff)', opacity: f.purged ? 0.7 : 1 }}>
          <Wrap {...wrapProps} title={f.name} style={{ display: 'block', textDecoration: 'none', color: 'var(--text)' }}>
            {f.kind === 'image' && openable ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/qa-board/files/${f.id}`} alt={f.name} style={{ display: 'block', width: 120, height: 90, objectFit: 'cover', borderRadius: 6 }} />
            ) : (
              <div style={{ width: 120, height: 90, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, fontSize: '.72rem', textAlign: 'center', wordBreak: 'break-all', overflow: 'hidden' }}>
                <span style={{ fontSize: '1.5rem' }}>{f.kind === 'image' ? '🖼️' : '📄'}</span>
                {f.name.length > 28 ? f.name.slice(0, 26) + '…' : f.name}
              </div>
            )}
          </Wrap>
          <div style={{ ...metaStyle, textAlign: 'center', marginTop: 3 }}>{f.purged ? '답변 후 지워짐' : fmtSize(f.size)}</div>
          {onRemove && (
            <button
              type="button" aria-label={`${f.name} 빼기`} onClick={() => onRemove(f.id)}
              style={{ position: 'absolute', top: -8, right: -8, width: 22, height: 22, borderRadius: 999, border: '1px solid var(--border)', background: '#fff', cursor: 'pointer', fontSize: '.7rem', lineHeight: 1 }}
            >
              ✕
            </button>
          )}
        </div>
        );
      })}
    </div>
  );
}

// 관리자 질문(mds/67)의 AI 답 상태. 맥의 감시 프로그램(scripts/qa/qa-watch.mjs)이 바꾼다.
const AI_STATE_LABEL = {
  wait: ['⏳ AI 답 기다리는 중', 'var(--warn)'],
  working: ['🤖 AI 가 답 쓰는 중', 'var(--pri)'],
  done: ['🤖 AI 답 완료', 'var(--ok)'],
  error: ['⚠️ AI 답 실패', 'var(--err)'],
};
function AiBadge({ state }) {
  const hit = AI_STATE_LABEL[state];
  if (!hit) return null;
  return (
    <span style={{
      display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: '.68rem', fontWeight: 700,
      background: hit[1], color: '#fff', whiteSpace: 'nowrap',
    }}>
      {hit[0]}
    </span>
  );
}

export default function QABoardPage() {
  const { user: me } = useAuth();
  const toast = useToast();
  const isAdmin = me?.role === 'admin';

  // view: {mode:'list'} | {mode:'write', edit?:question} | {mode:'view', id}
  const [view, setView] = useState({ mode: 'list' });
  // board: 'all'(선생님 게시판) | 'admin'(관리자 질문 — 관리자에게만 보이고 AI 가 답한다)
  const [board, setBoard] = useState('all');
  const adminBoard = isAdmin && board === 'admin';

  // ---- 목록 ----
  const [items, setItems] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  // 관리자는 접수함처럼 쓰도록 기본 필터를 '답변대기'로.
  const [statusF, setStatusF] = useState(() => (isAdmin ? 'open' : ''));
  const [catF, setCatF] = useState('');
  const [mineF, setMineF] = useState(false);

  const loadList = useCallback(async () => {
    setListLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusF) qs.set('status', statusF);
      if (catF) qs.set('category', catF);
      if (mineF) qs.set('mine', '1');
      if (adminBoard) qs.set('audience', 'admin');
      const data = await api('/api/qa-board?' + qs.toString());
      setItems(data.questions || []);
    } catch (e) {
      toast('목록을 불러오지 못했습니다: ' + (e.message || ''));
    } finally {
      setListLoading(false);
    }
  }, [statusF, catF, mineF, adminBoard, toast]);

  useEffect(() => {
    if (view.mode === 'list') loadList();
  }, [view.mode, loadList]);

  // ---- 상세 ----
  const [detail, setDetail] = useState(null); // { question, answers }
  const [detailLoading, setDetailLoading] = useState(false);
  const [answerText, setAnswerText] = useState('');
  const [answerBusy, setAnswerBusy] = useState(false);

  const openDetail = useCallback(async (id) => {
    setView({ mode: 'view', id });
    setDetail(null);
    setAnswerText('');
    setDetailLoading(true);
    try {
      const data = await api('/api/qa-board/' + id);
      setDetail(data);
    } catch (e) {
      toast('질문을 불러오지 못했습니다: ' + (e.message || ''));
      setView({ mode: 'list' });
    } finally {
      setDetailLoading(false);
    }
  }, [toast]);

  // 관리자 질문은 AI 답을 기다리는 동안 5초마다 다시 읽는다(답이 달리면 멈춤).
  const aiPending = view.mode === 'view' && ['wait', 'working'].includes(detail?.question?.ai_state);
  useEffect(() => {
    if (!aiPending) return undefined;
    const timer = setInterval(async () => {
      try {
        const data = await api('/api/qa-board/' + view.id);
        setDetail(data);
      } catch (_e) { /* 다음 차례에 다시 */ }
    }, 5000);
    return () => clearInterval(timer);
  }, [aiPending, view.id]);

  const [retryBusy, setRetryBusy] = useState(false);
  async function retryAi() {
    setRetryBusy(true);
    try {
      await api(`/api/qa-board/${view.id}/retry`, 'POST');
      setDetail((prev) => prev && ({ ...prev, question: { ...prev.question, ai_state: 'wait' } }));
      toast('AI 에게 다시 답을 요청했습니다.');
    } catch (e) {
      toast('다시 요청 실패: ' + (e.message || ''));
    } finally {
      setRetryBusy(false);
    }
  }

  async function submitAnswer() {
    const b = answerText.trim();
    if (!b) { toast('답변 내용을 입력해주세요.'); return; }
    setAnswerBusy(true);
    try {
      const data = await api(`/api/qa-board/${view.id}/answers`, 'POST', { body: b });
      setDetail((prev) => prev && ({
        question: { ...prev.question, status: 'answered' },
        answers: [...prev.answers, data.answer],
      }));
      setAnswerText('');
      toast('답변이 등록되었습니다.');
    } catch (e) {
      toast('답변 등록 실패: ' + (e.message || ''));
    } finally {
      setAnswerBusy(false);
    }
  }

  async function removeQuestion(q) {
    if (!window.confirm(`'${q.title}' 질문을 삭제할까요?\n달린 답변도 함께 삭제됩니다.`)) return;
    try {
      await api('/api/qa-board/' + q.id, 'DELETE');
      toast('질문을 삭제했습니다.');
      setView({ mode: 'list' });
    } catch (e) {
      toast('삭제 실패: ' + (e.message || ''));
    }
  }

  // ---- 작성/수정 ----
  const [form, setForm] = useState({ title: '', body: '', category: '', is_private: false });
  const [formBusy, setFormBusy] = useState(false);
  // 첨부: 고르는 즉시 올려 두고(id 받음), 질문을 등록할 때 file_ids 로 묶는다.
  const [files, setFiles] = useState([]);
  const [fileBusy, setFileBusy] = useState(false);
  const [fileNote, setFileNote] = useState('');

  async function addFiles(list) {
    const picked = Array.from(list || []);
    if (!picked.length) return;
    setFileBusy(true);
    const count = { image: files.filter((f) => f.kind === 'image').length, pdf: files.filter((f) => f.kind === 'pdf').length };
    try {
      for (const file of picked) {
        const kind = file.type === 'application/pdf' ? 'pdf' : file.type.startsWith('image/') ? 'image' : '';
        if (!kind) { toast(`'${file.name}' — 그림과 PDF 만 붙일 수 있습니다.`); continue; }
        if (count[kind] >= FILE_MAX[kind]) { toast(kind === 'pdf' ? 'PDF 는 2개까지 붙일 수 있습니다.' : '그림은 4장까지 붙일 수 있습니다.'); continue; }
        if (kind === 'pdf' && file.size > PDF_MAX_BYTES) { toast(`'${file.name}' — PDF 는 20MB 까지 붙일 수 있습니다.`); continue; }
        try {
          const blob = kind === 'image' ? await shrinkImage(file) : file;
          const name = kind === 'image' ? (file.name || '붙여넣은 그림').replace(/\.[^.]+$/, '') + '.jpg' : file.name;
          const mime = kind === 'image' ? 'image/jpeg' : 'application/pdf';
          // 3MB 조각으로 나눠 올린다(그림과 작은 PDF 는 한 조각).
          const parts = Math.max(1, Math.ceil(blob.size / CHUNK_BYTES));
          let saved = null;
          for (let i = 0; i < parts; i += 1) {
            const data = await blobToBase64(blob.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
            const last = i === parts - 1;
            const res = i === 0
              ? await api('/api/qa-board/files', 'POST', { name, mime, data, more: !last })
              : await api(`/api/qa-board/files/${saved.id}`, 'PATCH', { data, done: last });
            saved = res.file;
            if (parts > 1) setFileNote(`'${name}' 올리는 중 ${i + 1}/${parts}`);
          }
          setFileNote('');
          count[kind] += 1;
          setFiles((prev) => [...prev, saved]);
        } catch (e) {
          toast(`'${file.name || '그림'}' 올리기 실패: ` + (e.message || ''));
        }
      }
    } finally {
      setFileBusy(false);
      setFileNote('');
    }
  }
  // 글쓰기 칸에 그림을 붙여넣으면(Ctrl+V) 첨부로 받는다.
  function onPasteFiles(e) {
    const imgs = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    e.preventDefault();
    addFiles(imgs);
  }

  function startWrite(edit) {
    setForm(edit
      ? { title: edit.title, body: edit.body || '', category: edit.category || '', is_private: !!edit.is_private }
      : { title: '', body: '', category: '', is_private: false });
    setFiles([]);
    setView({ mode: 'write', edit: edit || null });
  }

  async function submitForm() {
    if (!form.title.trim()) { toast('제목을 입력해주세요.'); return; }
    setFormBusy(true);
    try {
      if (view.edit) {
        await api('/api/qa-board/' + view.edit.id, 'PATCH', form);
        toast('질문을 수정했습니다.');
        openDetail(view.edit.id);
      } else {
        const data = await api('/api/qa-board', 'POST', adminBoard
          ? { ...form, category: '', is_private: false, audience: 'admin', file_ids: files.map((f) => f.id) }
          : form);
        toast(adminBoard ? '질문이 등록되었습니다. AI 가 답을 씁니다.' : '질문이 등록되었습니다. 관리자가 확인 후 답변을 남깁니다.');
        openDetail(data.question.id);
      }
    } catch (e) {
      toast('저장 실패: ' + (e.message || ''));
    } finally {
      setFormBusy(false);
    }
  }

  // ─────────────────────────── 작성/수정 화면 ───────────────────────────
  if (view.mode === 'write') {
    const adminWrite = adminBoard || view.edit?.audience === 'admin';
    return (
      <div className="card" data-help="qa-form">
        <div className="card-title">{view.edit ? '✏️ 질문 수정' : adminBoard ? '✍️ 새 관리자 질문' : '✍️ 새 질문'}</div>
        <div className="card-subtitle">
          {adminBoard || view.edit?.audience === 'admin'
            ? '관리자에게만 보이는 질문입니다. 등록하면 AI 가 사이트 코드와 문서를 확인해 답을 씁니다.'
            : '관리자가 확인 후 답변을 남깁니다. 답변이 달리기 전까지 수정할 수 있어요.'}
        </div>

        <div style={{
          background: 'var(--pri-soft)', border: '1px solid var(--border)', borderRadius: 10,
          padding: '10px 14px', fontSize: '.78rem', lineHeight: 1.6, margin: '10px 0 14px',
        }}>
          🔒 <b>개인정보 보호</b> — 학생 실명·생년월일 등 식별 가능한 정보는 쓰지 마세요.
          학생은 <b>‘학생A’</b>처럼 비식별로 표기해주세요.
        </div>

        <div className="form-group">
          <label className="form-label">제목</label>
          <input
            className="form-input" maxLength={200} value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            placeholder="예: CICO 시작 전에 학부모 동의가 꼭 필요한가요?"
          />
        </div>
        {!adminWrite && <div className="form-group">
          <label className="form-label">분류</label>
          <select
            className="form-select" style={{ maxWidth: 220 }} value={form.category}
            onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
          >
            <option value="">분류 선택 (선택)</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>}
        <div className="form-group">
          <label className="form-label">내용</label>
          <textarea
            className="form-textarea" rows={8} maxLength={20000} value={form.body}
            onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
            onPaste={adminWrite && !view.edit ? onPasteFiles : undefined}
            placeholder={adminWrite ? '궁금한 점을 적어 주세요. 화면을 찍은 그림은 여기에 붙여넣어도 됩니다.' : '상황, 이미 시도해 본 것, 궁금한 점을 적어주세요.'}
          />
        </div>
        {adminWrite && !view.edit && (
          <div className="form-group">
            <label className="form-label">그림·PDF 붙이기 <span style={{ ...metaStyle, fontWeight: 400 }}>— 그림 4장, PDF 2개(각 20MB)까지. AI 가 함께 읽고 답합니다. 답이 달리면 첨부는 사이트에서 지워집니다.</span></label>
            <label className="btn btn-sm btn-ghost" style={{ cursor: fileBusy ? 'wait' : 'pointer' }}>
              {fileBusy ? (fileNote || '올리는 중…') : '📎 파일 고르기'}
              <input
                type="file" multiple accept="image/*,application/pdf" disabled={fileBusy} style={{ display: 'none' }}
                onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
              />
            </label>
            <FileList files={files} onRemove={(id) => setFiles((prev) => prev.filter((f) => f.id !== id))} />
          </div>
        )}
        {!adminWrite && <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '.82rem', marginBottom: 16, cursor: 'pointer' }} data-help="qa-private">
          <input
            type="checkbox" checked={form.is_private}
            onChange={(e) => setForm((f) => ({ ...f, is_private: e.target.checked }))}
          />
          🔒 비공개 질문 <span style={{ color: 'var(--muted)' }}>— 나와 관리자만 볼 수 있어요</span>
        </label>}

        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-pri" disabled={formBusy || fileBusy} onClick={submitForm} data-help="qa-submit">
            {formBusy ? '저장 중…' : view.edit ? '수정 저장' : '질문 등록'}
          </button>
          <button
            className="btn btn-ghost" disabled={formBusy}
            onClick={() => (view.edit ? openDetail(view.edit.id) : setView({ mode: 'list' }))}
          >
            취소
          </button>
        </div>
      </div>
    );
  }

  // ─────────────────────────── 상세 화면 ───────────────────────────
  if (view.mode === 'view') {
    const q = detail?.question;
    const answers = detail?.answers || [];
    const isOwner = q && me && q.user_id === me.id;
    return (
      <>
        <div className="card" data-help="qa-detail">
          <button className="btn btn-sm btn-ghost" onClick={() => setView({ mode: 'list' })}>← 목록으로</button>

          {detailLoading && <div style={{ padding: 20, color: 'var(--muted)' }}>불러오는 중…</div>}

          {q && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
                <StatusBadge status={q.status} />
                {q.category && <span style={{ ...metaStyle, fontWeight: 700 }}>[{q.category}]</span>}
                {q.is_private && <span style={metaStyle}>🔒 비공개</span>}
                {q.audience === 'admin' && <span style={metaStyle}>🛡️ 관리자 질문</span>}
                {q.audience === 'admin' && <AiBadge state={q.ai_state} />}
              </div>
              <h3 style={{ margin: '8px 0 4px', fontSize: '1.05rem' }}>{q.title}</h3>
              <div style={metaStyle}>
                {q.author_name || '(탈퇴한 사용자)'} · {fmtDate(q.created_at)}
              </div>
              {q.body && (
                <div style={{ marginTop: 12, fontSize: '.9rem', lineHeight: 1.7, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {q.body}
                </div>
              )}
              <FileList files={detail?.files} />
              <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                {isOwner && q.status === 'open' && q.ai_state !== 'working' && (
                  <button className="btn btn-sm btn-ghost" onClick={() => startWrite(q)} data-help="qa-edit">✏️ 수정</button>
                )}
                {isAdmin && q.audience === 'admin' && ['done', 'error'].includes(q.ai_state) && (
                  <button className="btn btn-sm btn-ghost" disabled={retryBusy} onClick={retryAi}>
                    {retryBusy ? '요청 중…' : '🔄 AI 답 다시 받기'}
                  </button>
                )}
                {(isOwner || isAdmin) && (
                  <button className="btn btn-sm btn-err" onClick={() => removeQuestion(q)} data-help="qa-delete">삭제</button>
                )}
              </div>
            </>
          )}
        </div>

        {q && (
          <div className="card" data-help="qa-answers">
            <div className="card-title">💬 답변 {answers.length > 0 ? answers.length : ''}</div>
            {answers.length === 0 && (
              <div style={{ ...metaStyle, padding: '6px 0 2px' }}>
                {q.audience !== 'admin' && '아직 답변이 없습니다. 관리자가 확인 후 답변을 남깁니다.'}
                {q.audience === 'admin' && q.ai_state === 'wait' && '아직 답이 없습니다. 담당자의 맥이 켜져 있으면 곧 AI 가 답을 쓰기 시작합니다. 이 화면은 저절로 새로 읽습니다.'}
                {q.audience === 'admin' && q.ai_state === 'working' && 'AI 가 사이트 코드와 문서를 확인하며 답을 쓰는 중입니다. 몇 분 걸릴 수 있습니다.'}
                {q.audience === 'admin' && q.ai_state === 'error' && `AI 가 답을 쓰지 못했습니다${q.ai_error ? ` (${q.ai_error})` : ''}. 위의 ‘AI 답 다시 받기’를 눌러 주세요.`}
                {q.audience === 'admin' && !['wait', 'working', 'error'].includes(q.ai_state) && '아직 답변이 없습니다.'}
              </div>
            )}
            {answers.map((a) => (
              <div key={a.id} style={{ borderTop: '1px solid var(--border)', padding: '12px 0' }} data-help="qa-answer-row">
                <div style={{ fontSize: '.8rem', fontWeight: 700 }}>
                  {a.is_ai ? '🤖 AI 답변' : `🛡️ ${a.author_name || '관리자'}`} <span style={{ ...metaStyle, fontWeight: 400 }}>· {fmtDate(a.created_at)}</span>
                </div>
                {a.is_ai ? (
                  <div style={{ marginTop: 6, fontSize: '.9rem', lineHeight: 1.7, wordBreak: 'break-word' }}>
                    <MarkdownView>{a.body}</MarkdownView>
                  </div>
                ) : (
                  <div style={{ marginTop: 6, fontSize: '.9rem', lineHeight: 1.7, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {a.body}
                  </div>
                )}
              </div>
            ))}

            {isAdmin && (
              <div style={{ borderTop: answers.length ? '1px solid var(--border)' : 'none', paddingTop: 12, marginTop: 4 }}>
                <div className="form-group">
                  <label className="form-label">{answers.length ? '추가 답변' : '답변 작성 (관리자)'}</label>
                  <textarea
                    className="form-textarea" rows={5} maxLength={20000} value={answerText}
                    onChange={(e) => setAnswerText(e.target.value)}
                    placeholder={q.audience === 'admin' ? '덧붙일 말이 있으면 적어 주세요(관리자끼리만 보입니다).' : '선생님이 현장에서 바로 적용할 수 있게 구체적으로 답변해주세요.'}
                  />
                </div>
                <button className="btn btn-pri" disabled={answerBusy} onClick={submitAnswer} data-help="qa-answer-submit">
                  {answerBusy ? '등록 중…' : '답변 등록'}
                </button>
              </div>
            )}
          </div>
        )}
      </>
    );
  }

  // ─────────────────────────── 목록 화면 ───────────────────────────
  const openCount = items.filter((i) => i.status === 'open').length;
  return (
    <div className="card" data-help="qa-board">
      {isAdmin && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
          {[['all', '❓ 선생님 게시판'], ['admin', '🤖 관리자 질문']].map(([v, label]) => (
            <button
              key={v}
              className={'btn btn-sm ' + (board === v ? 'btn-pri' : 'btn-ghost')}
              onClick={() => { setBoard(v); setStatusF(v === 'admin' ? '' : 'open'); setCatF(''); setMineF(false); }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <div className="card-title">{adminBoard ? '🤖 관리자 질문' : '❓ 질문 게시판'}</div>
          <div className="card-subtitle">
            {adminBoard
              ? <>관리자에게만 보이는 곳입니다. 사이트에 대해 물으면 <b>AI 가 코드와 문서를 확인해 답</b>합니다.</>
              : <>PBS·IEP·위기대응에 대해 질문을 남기면 <b>관리자가 직접 답변</b>합니다.</>}
            {isAdmin && !adminBoard && openCount > 0 && <b style={{ color: 'var(--warn-t)' }}> · 답변대기 {openCount}건</b>}
          </div>
        </div>
        <button className="btn btn-pri" onClick={() => startWrite(null)} data-help="qa-ask">✍️ 질문하기</button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '14px 0 10px', flexWrap: 'wrap' }} data-help="qa-filter">
        {[['', '전체'], ['open', '🕓 답변대기'], ['answered', '✅ 답변완료']].map(([v, label]) => (
          <button
            key={v || 'all'}
            className={'btn btn-sm ' + (statusF === v ? 'btn-pri' : 'btn-ghost')}
            onClick={() => setStatusF(v)}
          >
            {label}
          </button>
        ))}
        <select className="form-select" style={{ width: 'auto', padding: '6px 10px', fontSize: '.8rem' }} value={catF} onChange={(e) => setCatF(e.target.value)}>
          <option value="">전체 분류</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '.8rem', cursor: 'pointer' }}>
          <input type="checkbox" checked={mineF} onChange={(e) => setMineF(e.target.checked)} />
          내 질문만
        </label>
      </div>

      {listLoading && <div style={{ padding: 20, color: 'var(--muted)' }}>불러오는 중…</div>}
      {!listLoading && items.length === 0 && (
        <div style={{ padding: '28px 0', textAlign: 'center', color: 'var(--muted)', fontSize: '.85rem' }}>
          {statusF || catF || mineF ? '조건에 맞는 질문이 없습니다.' : '첫 질문을 남겨보세요!'}
        </div>
      )}
      {!listLoading && items.map((q) => (
        <button
          key={q.id}
          data-help="qa-row"
          onClick={() => openDetail(q.id)}
          style={{
            display: 'block', width: '100%', textAlign: 'left', background: 'transparent', border: 'none',
            borderTop: '1px solid var(--border)', padding: '12px 4px', cursor: 'pointer',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <StatusBadge status={q.status} />
            {q.audience === 'admin' && q.ai_state !== 'done' && <AiBadge state={q.ai_state} />}
            {q.category && <span style={{ ...metaStyle, fontWeight: 700 }}>[{q.category}]</span>}
            <span style={{ fontSize: '.9rem', fontWeight: 700, color: 'var(--text)' }}>
              {q.is_private && '🔒 '}{q.title}
            </span>
          </div>
          <div style={{ ...metaStyle, marginTop: 4 }}>
            {q.author_name || '(탈퇴한 사용자)'} · {fmtDate(q.created_at)}
            {q.answer_count > 0 && <> · 💬 답변 {q.answer_count}</>}
          </div>
        </button>
      ))}
    </div>
  );
}
