import type { CookiePair, CookieWrite } from './session-cookies';
import { filterCookieWrites, isSessionCookie, parseCookiePairs, planSessionCookies, resolveSessionCookies } from './session-cookies';

type NextCookieStore = {
  getAll(): { name: string; value: string }[];
  set(cookie: { name: string; value: string; [option: string]: unknown }): unknown;
};

/**
 * Next `cookies()` 위의 로그인 쿠키. 서버 컴포넌트·라우트 핸들러·서버 액션의 Supabase 클라이언트가 쓴다. 규칙은 session-cookies.ts 에 있다.
 *
 * - 읽기: 같은 이름이 겹쳐 오면 `cookies()` 는 마지막 것을 준다. 원본 Cookie 헤더에서 직접 고른다. 다만 이 요청에서 이미 쓰인
 *   세션(앞선 클라이언트의 갱신, middleware 의 갱신)은 `cookies()` 에만 있으므로 그것을 쓴다. 읽을 때마다 다시 본다 —
 *   한 요청에서 클라이언트를 여럿 만들어도 지난 refresh token 을 다시 쓰지 않는다.
 * - 쓰기: 호스트 전용으로, 조각 전부를 쓴다. `cookies()` 는 이름마다 하나만 쓰므로 `.picnic.fan` 사본은 만료시킬 수 없다.
 *   남은 사본은 다음 페이지 요청의 갱신이나 브라우저가 정리하고, 그때까지 모두 새 사본을 고른다.
 * - 서버 컴포넌트에서는 쓸 수 없다. 던지는 것을 무시한다.
 */
export function nextSessionCookies(store: NextCookieStore, headers: Headers) {
  const received = parseCookiePairs(headers.get('cookie'));
  const receivedLast = new Map(received.map((pair): [string, string] => [pair.name, pair.value]));

  const current = (): CookiePair[] => {
    const live = store.getAll().filter((cookie) => cookie.value !== '' || !isSessionCookie(cookie.name));
    const session = live.filter((cookie) => isSessionCookie(cookie.name));
    const expected = Array.from(receivedLast).filter(([name]) => isSessionCookie(name));
    const written = session.length !== expected.length || session.some(({ name, value }) => receivedLast.get(name) !== value);
    const other = live.filter((cookie) => !isSessionCookie(cookie.name));
    const source = written ? session.map((cookie) => ({ ...cookie, raw: '' })) : received.filter((pair) => isSessionCookie(pair.name));
    return [...other.map((cookie) => ({ ...cookie, raw: '' })), ...source];
  };

  return {
    getAll(): { name: string; value: string }[] {
      const pairs = current();
      const values = new Map<string, string>();
      for (const pair of pairs) if (!isSessionCookie(pair.name)) values.set(pair.name, pair.value);
      resolveSessionCookies(pairs).values.forEach((value, name) => values.set(name, value));
      return Array.from(values, ([name, value]) => ({ name, value }));
    },
    setAll(list: CookieWrite[]): void {
      const accepted = filterCookieWrites(list, { verifier: 'no-removal', keepSession: true });
      const secure = headers.get('x-forwarded-proto') === 'https';
      for (const { name, value, options } of planSessionCookies(resolveSessionCookies(current()), accepted, headers.get('host'), secure).cookies) {
        try {
          store.set({ ...options, name, value });
        } catch {
          // Server Component 에서는 쓸 수 없다
        }
      }
    },
  };
}
