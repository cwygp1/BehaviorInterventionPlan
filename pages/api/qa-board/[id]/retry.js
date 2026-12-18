import { sql } from '../../../../lib/db';
import { requireRole } from '../../../../lib/auth';
import { ensureQaSchemaCached } from '../../../../lib/ensureSchema';

// AI 답 다시 받기 — 관리자 전용(mds/67).
//   POST /api/qa-board/[id]/retry → { ai_state: 'wait' }
//   관리자 질문(audience='admin')만. 답을 쓰는 중(working)에는 받지 않는다.
export default requireRole(['admin'], async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  await ensureQaSchemaCached();

  const qid = Number(req.query.id);
  if (!Number.isInteger(qid) || qid <= 0) {
    return res.status(400).json({ error: 'Invalid question id' });
  }
  const updated = await sql`
    UPDATE qa_questions
       SET ai_state = 'wait', ai_error = '', updated_at = NOW()
     WHERE id = ${qid} AND audience = 'admin' AND ai_state <> 'working'
     RETURNING id
  `;
  if (updated.rows.length === 0) {
    return res.status(400).json({ error: '지금은 다시 요청할 수 없습니다.' });
  }
  const url = process.env.QA_NOTIFY_URL;
  if (url) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      await fetch(url, { method: 'POST', body: String(qid), signal: ctrl.signal });
      clearTimeout(timer);
    } catch (_err) { /* 알림 실패는 무시 — 감시 프로그램이 주기적으로 훑는다 */ }
  }
  return res.status(200).json({ ai_state: 'wait' });
});
