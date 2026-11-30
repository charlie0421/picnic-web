import type { CookieWrite, CookiePair, SessionCookies } from './session-cookies';
import { expiredSharedCookie, isSessionCookie, parseCookiePairs, planSessionCookies, resolveSessionCookies, serializeCookie } from './session-cookies';

/**
 * 브라우저 Supabase 클라이언트의 쿠키 저장소. 규칙은 session-cookies.ts 에 있다.
 * 만들 때 겹친 사본을 한 번 정리한다. document.cookie 는 읽기와 쓰기가 한 번에 끝나므로, 서버 응답과 달리
 * 그사이 갱신된 세션을 옛 값으로 덮지 않는다.
 */
export function createBrowserSessionCookies(doc: Document, location: Location) {
  const read = (): { pairs: CookiePair[]; session: SessionCookies } => {
    const pairs = parseCookiePairs(doc.cookie);
    return { pairs, session: resolveSessionCookies(pairs) };
  };
  const write = (session: SessionCookies, writes: CookieWrite[]) => {
    const plan = planSessionCookies(session, writes, location.hostname);
    // 호스트 전용을 먼저 쓴다. 도중에 멈춰도 세션이 사라지지 않는다.
    for (const cookie of plan.cookies) doc.cookie = serializeCookie(cookie);
    for (const name of plan.expireShared) doc.cookie = expiredSharedCookie(name);
  };

  try {
    const { session } = read();
    if (session.stale) write(session, Array.from(session.values, ([name, value]) => ({ name, value })));
  } catch {
    // 쿠키가 막힌 브라우저 — 클라이언트는 세션 없이 동작한다
  }

  return {
    getAll(): { name: string; value: string }[] {
      const { pairs, session } = read();
      const current = new Map<string, string>();
      for (const pair of pairs) if (!isSessionCookie(pair.name)) current.set(pair.name, pair.value);
      session.values.forEach((value, name) => current.set(name, value));
      return Array.from(current, ([name, value]) => ({ name, value }));
    },
    setAll(list: CookieWrite[]): void {
      write(read().session, list);
    },
  };
}
