import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { readResume, clearResume, captureResume } from '../lastPlace';

// '지난번 하던 곳' 읽기(lib/lastPlace.js) — 홈(기존 디자인)·오늘(새 디자인)의 띠가 같이 쓴다. 체험 계정은 없음.
//   적는 쪽: components/ui/LastPlaceTracker.jsx(기존) · components/layout/AppShell.jsx(새).

// 들어와서 한 번만 '이어 할 곳'을 잡는다 — 적는 쪽(추적)과 읽는 쪽(띠) 중 누가 먼저 불러도 같게.
//   (React는 자식 효과를 먼저 돌려서, 새 디자인에서는 띠가 추적보다 먼저 읽는다.) 새로고침하면 다시 한 번 잡는다.
let capturedUid = null;
export function captureOnce(uid) {
  if (!uid || capturedUid === uid || typeof window === 'undefined') return;
  capturedUid = uid;
  try { captureResume({ local: window.localStorage, session: window.sessionStorage, uid }); } catch (_e) { /* noop */ }
}

export function useResume() {
  const { user } = useAuth();
  const uid = user && !user.is_demo ? user.id : null;
  const [resume, setResume] = useState(null);
  useEffect(() => {
    if (!uid) { setResume(null); return; }
    captureOnce(uid);
    try { setResume(readResume({ session: window.sessionStorage, uid })); } catch (_e) { /* noop */ }
  }, [uid]);
  const drop = useCallback(() => {
    setResume(null);
    try { if (uid) clearResume({ session: window.sessionStorage, uid }); } catch (_e) { /* noop */ }
  }, [uid]);
  return { resume, drop };
}
