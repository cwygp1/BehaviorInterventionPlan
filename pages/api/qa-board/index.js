import { query, sql } from '../../../lib/db';
import { requireAuth, getUserRole, isDemoReq, rejectDemo } from '../../../lib/auth';
import { ensureQaSchemaCached } from '../../../lib/ensureSchema';

export const QA_CATEGORIES = ['Tier1', 'Tier2', 'Tier3', 'IEP', '위기대응', '기타'];

// 질문 게시판 (사람 관리자가 답변) — mds/28 Part B.
//   GET  /api/qa-board?status=&category=&mine=1 → { questions }
//        비공개(is_private) 글은 작성자·관리자에게만 보인다.
//   POST /api/qa-board { title, body, category, is_private } → { question }
// 관리자 질문 창구(mds/67): ?audience=admin 목록과 audience:'admin' 글쓰기는 관리자만.
//   관리자 질문은 ai_state='wait' 로 저장되고, 맥의 scripts/qa/qa-watch.mjs 가 AI 답을 단다.

// 새 관리자 질문을 맥 쪽 감시 프로그램에 알린다(질문 번호만 보냄). 주소가 없거나 실패해도 저장은 그대로다 —
// 감시 프로그램이 주기적으로 한 번씩 훑어 놓친 질문을 줍는다.
async function notifyAdminQuestion(id) {
  const url = process.env.QA_NOTIFY_URL;
  if (!url) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    await fetch(url, { method: 'POST', body: String(id), signal: ctrl.signal });
    clearTimeout(timer);
  } catch (_err) { /* 알림 실패는 무시 */ }
}

export default requireAuth(async function handler(req, res) {
  await ensureQaSchemaCached();

  if (req.method === 'GET') {
    const role = await getUserRole(req.userId);
    const isAdmin = role === 'admin';
    const { status = '', category = '', mine = '', audience = '' } = req.query;
    const adminBoard = audience === 'admin';
    if (adminBoard && !isAdmin) return res.status(403).json({ error: '관리자만 볼 수 있습니다.' });

    // 동적 필터 — 태그드 템플릿은 조건부 조립이 안 되므로 파라미터 쿼리 사용.
    const where = ['(NOT q.is_private OR q.user_id = $1 OR $2)'];
    const params = [req.userId, isAdmin];
    // 관리자 질문은 선생님 게시판 목록에 아예 나오지 않는다(관리자에게도 따로 탭에서만).
    where.push(adminBoard ? "q.audience = 'admin'" : "COALESCE(q.audience, 'all') <> 'admin'");
    if (status === 'open' || status === 'answered') {
      params.push(status);
      where.push(`q.status = $${params.length}`);
    }
    if (category) {
      params.push(String(category).slice(0, 50));
      where.push(`q.category = $${params.length}`);
    }
    if (mine === '1') {
      where.push('q.user_id = $1');
    }
    const result = await query(
      `SELECT q.id, q.user_id, q.title, q.category, q.is_private, q.status,
              q.audience, q.ai_state,
              q.created_at, q.updated_at,
              u.name AS author_name,
              (SELECT COUNT(*)::int FROM qa_answers a WHERE a.question_id = q.id) AS answer_count
         FROM qa_questions q
         LEFT JOIN users u ON u.id = q.user_id
        WHERE ${where.join(' AND ')}
        ORDER BY q.id DESC
        LIMIT 300`,
      params
    );
    return res.status(200).json({ questions: result.rows, role });
  }

  if (req.method === 'POST') {
    if (isDemoReq(req)) return rejectDemo(res); // 체험 계정은 질문 글을 남기지 않는다(24시간 뒤 사라지는 계정)
    const { title, body, category, is_private, audience, file_ids } = req.body || {};
    const t = typeof title === 'string' ? title.trim() : '';
    const b = typeof body === 'string' ? body.trim() : '';
    if (!t) return res.status(400).json({ error: '제목을 입력해주세요.' });
    if (t.length > 200) return res.status(400).json({ error: '제목은 200자 이내로 입력해주세요.' });
    if (b.length > 20000) return res.status(400).json({ error: '내용이 너무 깁니다(2만 자 이내).' });
    const cat = QA_CATEGORIES.includes(category) ? category : '';
    const priv = is_private === true;
    const forAdmin = audience === 'admin';
    if (forAdmin && (await getUserRole(req.userId)) !== 'admin') {
      return res.status(403).json({ error: '관리자만 쓸 수 있습니다.' });
    }
    const aud = forAdmin ? 'admin' : 'all';
    // 첨부는 관리자 질문에만. 미리 올려 둔 내 파일(question_id NULL)만 묶는다 — 그림 4·PDF 2.
    const fileIds = forAdmin && Array.isArray(file_ids)
      ? [...new Set(file_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 6)
      : [];
    if (fileIds.length) {
      const mine = await query(
        'SELECT kind FROM qa_files WHERE id = ANY($1::int[]) AND user_id = $2 AND question_id IS NULL AND complete = true',
        [fileIds, req.userId]
      );
      const imgs = mine.rows.filter((r) => r.kind === 'image').length;
      const pdfs = mine.rows.filter((r) => r.kind === 'pdf').length;
      if (mine.rows.length !== fileIds.length) return res.status(400).json({ error: '첨부 파일을 찾지 못했습니다. 다시 붙여 주세요.' });
      if (imgs > 4 || pdfs > 2) return res.status(400).json({ error: '그림은 4장, PDF 는 2개까지 붙일 수 있습니다.' });
    }
    // 첨부가 있으면 다 묶은 뒤에 'wait' 로 바꾼다(묶기 전에 AI 가 시작하지 않게).
    const aiState = forAdmin ? 'wait' : 'off';

    const result = await sql`
      INSERT INTO qa_questions (user_id, title, body, category, is_private, audience, ai_state)
      VALUES (${req.userId}, ${t}, ${b}, ${cat}, ${priv}, ${aud}, ${fileIds.length ? 'off' : aiState})
      RETURNING id, user_id, title, body, category, is_private, status, audience, ai_state, created_at, updated_at
    `;
    if (fileIds.length) {
      const qid = result.rows[0].id;
      await query(
        'UPDATE qa_files SET question_id = $1 WHERE id = ANY($2::int[]) AND user_id = $3 AND question_id IS NULL',
        [qid, fileIds, req.userId]
      );
      await sql`UPDATE qa_questions SET ai_state = ${aiState} WHERE id = ${qid}`;
      result.rows[0].ai_state = aiState;
    }
    if (forAdmin) await notifyAdminQuestion(result.rows[0].id);
    return res.status(201).json({ question: result.rows[0] });
  }

  return res.status(405).json({ error: 'Method not allowed' });
});
