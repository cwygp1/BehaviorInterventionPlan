import { studentProgress, STATE_MARK, STATE_WORD } from '../../lib/studentProgress';

// 학생별 진행 요약 줄 — 화면마다 어디까지 해 뒀는지 한 줄로, 누르면 그 화면으로(lib/studentProgress.js).
//   data(학생 전체 자료)·dash(현황판의 이 학생 칸) 중 아직 안 온 쪽 항목은 빠진 채로 그린다.
//   plain: 새 디자인 학생 수첩 머리 아래 — 카드 테두리·제목 없이 칸만(머리에 학생 이름이 이미 있다).
export default function StudentProgressLine({ code, data, dash, onNavigate, plain = false }) {
  const items = studentProgress({ data, dash });
  if (!items.length) return null;
  return (
    <div className={plain ? 'stu-prog stu-prog-plain' : 'card stu-prog'} role="group" aria-label={`${code} 학생이 지금까지 해 둔 것`}>
      {!plain && <div className="stu-prog-k">📋 <b>{code}</b> 학생 — 지금까지 해 둔 것 <span className="stu-prog-sub">누르면 그 화면으로 가요</span></div>}
      <div className="stu-prog-items">
        {items.map((it) => (
          <button
            key={it.key}
            type="button"
            className={'stu-prog-item ' + it.state}
            onClick={() => onNavigate(it.page)}
            title={`${it.name} — ${STATE_WORD[it.state]}`}
          >
            <span className="stu-prog-mark" aria-hidden="true">{STATE_MARK[it.state]}</span>
            <span className="stu-prog-name">{it.name}</span>
            <span className="stu-prog-text">{it.text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
