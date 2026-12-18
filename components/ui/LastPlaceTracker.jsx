import { useEffect } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useStudents } from '../../contexts/StudentContext';
import { writeLast } from '../../lib/lastPlace';
import { captureOnce } from '../../lib/hooks/useResume';

// '지난번 하던 곳' 적어 두기(lib/lastPlace.js) — 화면에는 아무것도 그리지 않는다.
//   들어와서 처음 한 번은 오래된 마지막 기록을 '이어 할 곳'으로 잡고, 그 뒤로는 화면·학생이 바뀔 때마다 적는다.
//   체험 계정은 대본대로 움직이므로 적지 않는다.
export default function LastPlaceTracker({ activePage }) {
  const { user } = useAuth();
  const { curStu } = useStudents();
  const uid = user && !user.is_demo ? user.id : null;
  const stuId = curStu ? curStu.id : null;
  const stuCode = curStu ? curStu.code : '';
  useEffect(() => {
    if (!uid || typeof window === 'undefined') return;
    try {
      captureOnce(uid);
      writeLast({ local: window.localStorage, uid, page: activePage, stuId, stuCode });
    } catch (_e) { /* 저장소를 못 쓰는 브라우저 — 기능만 빠진다 */ }
  }, [uid, activePage, stuId, stuCode]);
  return null;
}
