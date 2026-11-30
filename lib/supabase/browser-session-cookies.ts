import type { CookiePair, CookieWrite, SessionCookies } from './session-cookies';
import {
  expiredSharedCookie,
  filterCookieWrites,
  isSessionCookie,
  parseCookiePairs,
  planSessionCookies,
  resolveSessionCookies,
  serializeCookie,
  sharedCookieDomain,
} from './session-cookies';

/** auth-js 는 세션을 지운 직후 같은 흐름에서 검증값을 지운다(`_removeSession`). 이 시간 안의 검증값 삭제는 그것으로 본다. */
const SESSION_TEARDOWN_MS = 1000;

/**
 * 브라우저 Supabase 클라이언트의 쿠키 저장소. 규칙은 session-cookies.ts 에 있다.
 *
 * 만들 때 겹친 사본을 한 번 정리한다. document.cookie 는 범위를 알려 주지 않지만, `.picnic.fan` 사본을 지우고 다시 읽으면
 * 남는 것이 호스트 전용 사본이다. 그래서 두 사본을 섞지 않고 정확히 나눌 수 있다. 더 최근에 발급된 쪽을 호스트 전용으로 남긴다.
 */
export function createBrowserSessionCookies(doc: Document, location: Location) {
  const secure = location.protocol === 'https:';
  let sessionRemovedAt = -Infinity;

  const sessionPairs = () => parseCookiePairs(doc.cookie).filter((pair) => isSessionCookie(pair.name));
  const write = (session: SessionCookies, writes: CookieWrite[]) => {
    const plan = planSessionCookies(session, writes, location.hostname, secure);
    // 호스트 전용을 먼저 쓴다. 도중에 멈춰도 세션이 사라지지 않는다.
    for (const cookie of plan.cookies) doc.cookie = serializeCookie(cookie);
    for (const name of plan.expireShared) doc.cookie = expiredSharedCookie(name);
  };

  const repair = () => {
    const before = sessionPairs();
    const mixed = resolveSessionCookies(before);
    if (!mixed.stale || !sharedCookieDomain(location.hostname)) return;

    mixed.names.forEach((name) => { doc.cookie = expiredSharedCookie(name); });
    const own = sessionPairs();
    const left = own.map((pair) => pair.raw);
    const shared: CookiePair[] = before.filter((pair) => {
      const at = left.indexOf(pair.raw);
      if (at >= 0) left.splice(at, 1);
      return at < 0;
    });

    const ownSession = resolveSessionCookies(own);
    const sharedSession = resolveSessionCookies(shared);
    // 시각이 같으면 호스트 전용: 지금 코드는 호스트 전용으로만 쓰므로 `.picnic.fan` 사본이 더 오래됐다.
    const best = sharedSession.expiry > ownSession.expiry ? sharedSession : ownSession;
    const chosen = best.expiry >= 0 ? best : mixed;
    if (chosen === ownSession && !ownSession.stale) return;
    write({ ...chosen, names: mixed.names }, Array.from(chosen.values, ([name, value]) => ({ name, value })));
  };

  try {
    repair();
  } catch {
    // 쿠키가 막힌 브라우저 — 클라이언트는 세션 없이 동작한다
  }

  return {
    getAll(): { name: string; value: string }[] {
      const pairs = parseCookiePairs(doc.cookie);
      const current = new Map<string, string>();
      for (const pair of pairs) if (!isSessionCookie(pair.name)) current.set(pair.name, pair.value);
      resolveSessionCookies(pairs).values.forEach((value, name) => current.set(name, value));
      return Array.from(current, ([name, value]) => ({ name, value }));
    },
    setAll(list: CookieWrite[]): void {
      const session = list.filter((entry) => isSessionCookie(entry.name));
      if (session.length > 0 && session.every((entry) => !entry.value)) sessionRemovedAt = Date.now();
      const teardown = Date.now() - sessionRemovedAt < SESSION_TEARDOWN_MS;
      write(resolveSessionCookies(sessionPairs()), filterCookieWrites(list, teardown ? { verifier: 'no-removal' } : {}));
    },
  };
}
