import type { CookieWrite, SessionCookies } from './session-cookies';
import {
  expiredSharedCookie,
  filterCookieWrites,
  isSessionCookie,
  parseCookiePairs,
  planSessionCookies,
  resolveSessionCookies,
  serializeCookie,
  stagedSession,
  withoutObsoleteNames,
} from './session-cookies';

type FlowMethods = { initialize(): Promise<unknown>; exchangeCodeForSession: unknown; signInWithOAuth: unknown };

/**
 * 브라우저 Supabase 클라이언트의 쿠키 저장소. 규칙은 session-cookies.ts 에 있다.
 *
 * 사본이 겹치면 서버와 같은 것을 고른다. 쓸 때는 호스트 전용으로 **먼저** 쓰고 `.picnic.fan` 사본을 만료시키므로,
 * 도중에 멈추거나 그사이 요청이 나가도 최근 세션이 항상 남아 있다.
 */
export function createBrowserSessionCookies(doc: Document, location: Location) {
  const secure = location.protocol === 'https:';
  let flows = 0;

  const sessionPairs = () => parseCookiePairs(doc.cookie).filter((pair) => isSessionCookie(pair.name));
  const write = (session: SessionCookies, writes: CookieWrite[]) => {
    const plan = planSessionCookies(session, writes, location.hostname, secure);
    const staged = stagedSession(plan.cookies);
    if (staged) doc.cookie = serializeCookie(staged);
    for (const cookie of withoutObsoleteNames(session, plan.cookies)) doc.cookie = serializeCookie(cookie);
    for (const name of plan.expireShared) doc.cookie = expiredSharedCookie(name);
    if (staged) doc.cookie = serializeCookie({ ...staged, value: '', options: { ...staged.options, maxAge: 0 } });
  };

  return {
    getAll(): { name: string; value: string }[] {
      const pairs = parseCookiePairs(doc.cookie);
      const current = new Map<string, string>();
      for (const pair of pairs) if (!isSessionCookie(pair.name)) current.set(pair.name, pair.value);
      resolveSessionCookies(pairs).values.forEach((value, name) => current.set(name, value));
      return Array.from(current, ([name, value]) => ({ name, value }));
    },
    setAll(list: CookieWrite[]): void {
      write(resolveSessionCookies(sessionPairs()), filterCookieWrites(list, flows > 0 ? {} : { verifier: 'no-removal' }));
    },
    /**
     * 검증값은 로그인을 시작하는 동안(오래된 것 밀어내기)과 코드를 교환하는 동안에만 지울 수 있게 한다.
     * 그 밖의 삭제는 auth-js 가 세션을 정리하면서 하는 것으로, 다른 탭에서 진행 중인 로그인을 끊는다.
     * 초기화가 끝난 뒤에 허용한다. 초기화는 저장된 세션을 갱신하고, 폐기됐으면 검증값까지 지운다.
     */
    guardFlows<T extends FlowMethods>(auth: T): void {
      for (const name of ['exchangeCodeForSession', 'signInWithOAuth'] as const) {
        const original = auth[name] as (...args: unknown[]) => Promise<unknown>;
        auth[name] = (async (...args: unknown[]) => {
          await auth.initialize().catch(() => {});
          flows += 1;
          try {
            return await original.apply(auth, args);
          } finally {
            flows -= 1;
          }
        }) as T[typeof name];
      }
    },
  };
}
