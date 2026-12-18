import { sql } from '../../../../lib/db';
import { requireRole } from '../../../../lib/auth';
import { ensureQaSchemaCached } from '../../../../lib/ensureSchema';

// 관리자 질문 첨부 올리기 — 관리자 전용(mds/67 2묶음).
//   POST /api/qa-board/files { name, mime, data(base64), more? } → { file: { id, name, mime, size, kind } }
//   큰 PDF 는 3MB 조각으로 나눠 올린다(Vercel 이 한 번에 받는 크기 4.5MB 때문): 첫 조각을 more:true 로 여기에,
//   나머지를 PATCH /api/qa-board/files/[fid] { data, done } 로 덧붙인다.
//   질문보다 먼저 올린다(question_id NULL). 질문을 등록할 때 file_ids 로 묶는다 —
//   질문이 먼저 저장되면 첨부가 붙기 전에 AI 가 답을 쓰기 시작할 수 있어서다.
//   그림은 브라우저가 줄여서 보낸다. 묶이지 않은 채 하루 지난 내 파일은 여기서 지운다.
export const config = { api: { bodyParser: { sizeLimit: '4.5mb' } } };

export const QA_CHUNK_BYTES = 3 * 1024 * 1024;
export const QA_FILE_LIMITS = { image: { count: 4, bytes: 1.5 * 1024 * 1024 }, pdf: { count: 2, bytes: 20 * 1024 * 1024 } };
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];

export default requireRole(['admin'], async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  await ensureQaSchemaCached();

  const { name, mime, data, more } = req.body || {};
  const kind = IMAGE_MIMES.includes(mime) ? 'image' : mime === 'application/pdf' ? 'pdf' : '';
  if (!kind) return res.status(400).json({ error: '그림(JPG·PNG·WEBP)과 PDF 만 올릴 수 있습니다.' });
  if (typeof data !== 'string' || !data) return res.status(400).json({ error: '파일 내용이 없습니다.' });
  let buf;
  try { buf = Buffer.from(data, 'base64'); } catch (_e) { buf = null; }
  if (!buf || buf.length === 0) return res.status(400).json({ error: '파일을 읽지 못했습니다.' });
  if (buf.length > Math.min(QA_FILE_LIMITS[kind].bytes, QA_CHUNK_BYTES)) {
    return res.status(400).json({ error: kind === 'pdf' ? 'PDF 조각이 너무 큽니다.' : '그림이 너무 큽니다.' });
  }
  const partial = kind === 'pdf' && more === true;
  // 내용 앞부분으로 한 번 더 확인(이름·mime 만 믿지 않는다).
  const head = buf.subarray(0, 12);
  const looksOk = kind === 'pdf'
    ? head.subarray(0, 4).toString('latin1') === '%PDF'
    : (head[0] === 0xff && head[1] === 0xd8) || head.subarray(1, 4).toString('latin1') === 'PNG' || head.subarray(8, 12).toString('latin1') === 'WEBP';
  if (!looksOk) return res.status(400).json({ error: '파일 형식이 맞지 않습니다.' });

  await sql`DELETE FROM qa_files WHERE user_id = ${req.userId} AND question_id IS NULL AND created_at < NOW() - INTERVAL '1 day'`;
  const pending = await sql`SELECT COUNT(*)::int AS n FROM qa_files WHERE user_id = ${req.userId} AND question_id IS NULL`;
  if (pending.rows[0].n >= 20) return res.status(400).json({ error: '올려 둔 파일이 너무 많습니다. 잠시 뒤 다시 해 주세요.' });

  // Buffer 를 그대로 넘기면 드라이버가 JSON 글자로 바꿔 저장한다 — base64 로 넘겨 DB 에서 푼다.
  const safeName = String(name || (kind === 'pdf' ? '문서.pdf' : '그림')).replace(/[\\/\0]/g, '_').slice(0, 200);
  const inserted = await sql`
    INSERT INTO qa_files (user_id, kind, name, mime, size, data, complete)
    VALUES (${req.userId}, ${kind}, ${safeName}, ${mime}, ${buf.length}, decode(${buf.toString('base64')}, 'base64'), ${!partial})
    RETURNING id, name, mime, size, kind
  `;
  return res.status(201).json({ file: inserted.rows[0] });
});
