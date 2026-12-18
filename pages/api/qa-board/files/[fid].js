import { sql } from '../../../../lib/db';
import { requireAuth, getUserRole } from '../../../../lib/auth';
import { ensureQaSchemaCached } from '../../../../lib/ensureSchema';
import { QA_FILE_LIMITS, QA_CHUNK_BYTES } from './index';

// 첨부 보기·이어 올리기.
//   GET   /api/qa-board/files/[fid] — 질문과 같은 규칙으로 막는다: 관리자 질문은 관리자만, 비공개는 작성자·관리자만.
//         아직 질문에 묶이지 않은 파일은 올린 사람만. 안 되면 없는 파일로 응답(404).
//         AI 답이 달려 내용이 지워진 파일은 410, 한 번에 내보낼 수 없는 큰 파일(4MB 초과)은 413.
//   PATCH /api/qa-board/files/[fid] { data(base64), done } — 큰 PDF 의 다음 조각 덧붙이기(올린 사람, 질문에 묶기 전만).
export const config = { api: { bodyParser: { sizeLimit: '4.5mb' } } };
const VIEW_MAX_BYTES = 4 * 1024 * 1024;

export default requireAuth(async function handler(req, res) {
  await ensureQaSchemaCached();

  const fid = Number(req.query.fid);
  if (!Number.isInteger(fid) || fid <= 0) return res.status(400).json({ error: 'Invalid file id' });
  const me = Number(req.userId);

  if (req.method === 'PATCH') {
    if ((await getUserRole(req.userId)) !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    const { data, done } = req.body || {};
    let buf = null;
    try { buf = typeof data === 'string' && data ? Buffer.from(data, 'base64') : null; } catch (_e) { buf = null; }
    if (!buf || buf.length === 0 || buf.length > QA_CHUNK_BYTES) return res.status(400).json({ error: '조각 크기가 맞지 않습니다.' });
    const updated = await sql`
      UPDATE qa_files
         SET data = data || decode(${buf.toString('base64')}, 'base64'),
             size = size + ${buf.length},
             complete = ${done === true}
       WHERE id = ${fid} AND user_id = ${me} AND question_id IS NULL AND complete = false
         AND kind = 'pdf' AND size + ${buf.length} <= ${QA_FILE_LIMITS.pdf.bytes}
       RETURNING id, name, mime, size, kind, complete
    `;
    if (updated.rows.length === 0) return res.status(400).json({ error: 'PDF 는 20MB 까지 올릴 수 있습니다.' });
    return res.status(200).json({ file: updated.rows[0] });
  }

  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const found = await sql`
    SELECT f.user_id, f.name, f.mime, f.kind, f.size, f.purged_at, f.question_id,
           q.audience, q.is_private, q.user_id AS q_user_id
      FROM qa_files f
      LEFT JOIN qa_questions q ON q.id = f.question_id
     WHERE f.id = ${fid}
  `;
  const f = found.rows[0];
  let ok = false;
  if (f) {
    if (f.question_id == null) ok = f.user_id === me;
    else {
      const isAdmin = (await getUserRole(req.userId)) === 'admin';
      ok = isAdmin || (f.audience !== 'admin' && (!f.is_private || f.q_user_id === me));
    }
  }
  if (!ok) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
  if (f.purged_at) return res.status(410).json({ error: '답변이 달려 사이트에서는 지워진 첨부입니다.' });
  if (f.size > VIEW_MAX_BYTES) return res.status(413).json({ error: '큰 파일은 사이트에서 바로 열 수 없습니다.' });

  const body = await sql`SELECT encode(data, 'base64') AS b64 FROM qa_files WHERE id = ${fid}`;
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  return res.status(200).send(Buffer.from(body.rows[0].b64, 'base64'));
});
