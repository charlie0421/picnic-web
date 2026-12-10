import { CookieJar } from 'jsdom';

/**
 * 로그인 쿠키 시험 도구. 쿠키 저장소는 jsdom 의 tough-cookie(RFC 6265)라 같은 이름의 쿠키를
 * 호스트 전용과 `.picnic.fan` 두 범위로 실제 브라우저처럼 따로 보관하고, 만든 순서로 보낸다.
 * 가짜 Auth 서버는 refresh token 을 매번 바꾸고, 지난 토큰을 다시 쓰면 세션을 폐기한다(재사용 허용 시간 0초).
 */
export const SUPABASE_URL = 'https://api.picnic.fan';
export const STORAGE_KEY = 'sb-api-auth-token';
export const VERIFIER_KEY = `${STORAGE_KEY}-code-verifier`;
export const SITE = 'https://www.picnic.fan';
export const USER_ID = '00000000-0000-0000-0000-000000000001';

const base64url = (text: string) => Buffer.from(text, 'utf8').toString('base64url');
export const encoded = (value: unknown) => `base64-${base64url(JSON.stringify(value))}`;
export const nowSeconds = () => Math.floor(Date.now() / 1000);

export type FixtureSession = {
  access_token: string;
  refresh_token: string;
  token_type: 'bearer';
  expires_in: number;
  expires_at: number;
  user: Record<string, unknown>;
};

export function session(refreshToken: string, expiresAt: number, options: { padding?: number; userId?: string; name?: string; claims?: number } = {}): FixtureSession {
  const id = options.userId ?? USER_ID;
  const metadata = { name: options.name ?? 'user' };
  const jwt = [
    base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
    // claims 는 access token 을 길게 만들어 자격 정보가 여러 조각에 걸치게 한다.
    base64url(JSON.stringify({ sub: id, exp: expiresAt, role: 'authenticated', aud: 'authenticated', user_metadata: metadata, claims: 'c'.repeat(options.claims ?? 0) })),
    base64url('signature'),
  ].join('.');
  return {
    // GoTrue 응답의 순서다. 자격 정보가 user 앞에 온다.
    access_token: jwt,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
    refresh_token: refreshToken,
    // padding 은 세션을 3180자보다 길게 만들어 조각 쿠키(.0, .1, …)로 나뉘게 한다.
    user: { id, aud: 'authenticated', role: 'authenticated', email: 'user@example.test', padding: 'x'.repeat(options.padding ?? 0), user_metadata: metadata },
  };
}

export function cookiePairs(value: FixtureSession): [string, string][] {
  const text = encoded(value);
  if (text.length <= 3180) return [[STORAGE_KEY, text]];
  const chunks = text.match(/.{1,3180}/g)!;
  return chunks.map((chunk, index) => [`${STORAGE_KEY}.${index}`, chunk]);
}

export class Browser {
  readonly jar = new CookieJar();
  constructor(readonly origin = SITE) {}

  put(value: FixtureSession, scope: 'host' | 'shared') {
    for (const [name, text] of cookiePairs(value)) this.putCookie(name, text, scope);
  }
  putCookie(name: string, value: string, scope: 'host' | 'shared') {
    const domain = scope === 'shared' ? '; Domain=.picnic.fan' : '';
    this.jar.setCookieSync(`${name}=${value}; Path=/; Max-Age=34560000; SameSite=Lax${domain}`, this.origin);
  }
  header() {
    return this.jar.getCookieStringSync(this.origin);
  }
  receive(response: { headers: Headers }) {
    for (const line of response.headers.getSetCookie()) {
      this.jar.setCookieSync(line, this.origin, { ignoreError: true });
    }
  }
  /** 저장된 로그인 쿠키를 `이름@범위` 로 돌려준다. */
  scopes(match: RegExp = /auth-token/) {
    return this.jar
      .getCookiesSync(this.origin)
      .filter((cookie) => match.test(cookie.key))
      .map((cookie) => `${cookie.key}@${cookie.hostOnly ? 'host' : 'shared'}`)
      .sort();
  }
  /** 호스트 전용 사본만 모아 해석한 세션. */
  hostSession(): FixtureSession | null {
    const own = new Map(
      this.jar.getCookiesSync(this.origin).filter((cookie) => cookie.hostOnly).map((cookie) => [cookie.key, cookie.value]),
    );
    let text = own.get(STORAGE_KEY) ?? '';
    for (let i = 0; !own.has(STORAGE_KEY) && own.has(`${STORAGE_KEY}.${i}`); i += 1) text += own.get(`${STORAGE_KEY}.${i}`);
    if (!text) return null;
    return JSON.parse(Buffer.from(text.replace(/^base64-/, ''), 'base64url').toString('utf8'));
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
  });

/** 필수 약관 동의 상태 RPC(get_required_agreement_status) 의 답 (PICNIC-3353). */
export type FixtureAgreement = 'agreed' | 'required' | 'unavailable' | 'forbidden' | 'session-expired';

const AGREED_AT = '2026-12-01T09:00:00.000Z';

/** 요청 토큰의 sub. 응답의 user_id 를 요청 사용자와 맞춘다. */
function subjectOf(init?: RequestInit): string {
  const token = (new Headers(init?.headers).get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  try {
    const sub = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')).sub;
    return typeof sub === 'string' ? sub : USER_ID;
  } catch {
    return USER_ID;
  }
}

function agreementReply(kind: FixtureAgreement, userId: string): Response {
  switch (kind) {
    case 'agreed':
      return json({ user_id: userId, agreed: true, terms: AGREED_AT, privacy: AGREED_AT });
    case 'required':
      return json({ user_id: userId, agreed: false, terms: AGREED_AT, privacy: null });
    case 'forbidden':
      return json({ code: '42501', message: 'inactive', details: null, hint: null }, 403);
    case 'session-expired':
      return json({ code: 'PGRST301', message: 'JWT expired', details: null, hint: null }, 401);
    case 'unavailable':
    default:
      return json({ code: '40001', message: 'retry', details: null, hint: null }, 500);
  }
}

export class AuthServer {
  /** 지금 유효한 refresh token. null 이면 세션이 폐기됐다. */
  current: string | null;
  reused: string[] = [];
  refreshed: string[] = [];
  exchanged = 0;
  padding = 0;
  withdrawn = false;
  /** 회원 조회가 실패한다. */
  profileFails = false;
  /** 코드 교환이 읽을 수 없는 답을 준다(auth-js 는 이때 오류를 돌려주지 않고 던진다). */
  exchangeBroken = false;
  /** 로그아웃 요청의 범위(local·global). */
  logoutScopes: (string | null)[] = [];
  /** 500 이면 Supabase 로그아웃이 실패한다(auth-js 는 이때 세션을 지우지 않는다). */
  logoutStatus = 204;
  /** 동의 상태 RPC 의 답. 기본값은 동의 완료라 기존 시험의 결과를 바꾸지 않는다. */
  agreement: FixtureAgreement = 'agreed';
  /** 동의 상태 RPC 에 실린 access token(요청 순서). 호출 횟수도 이것으로 센다. */
  agreementTokens: string[] = [];
  private sequence = 0;

  constructor(current: string | null) {
    this.current = current;
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/token?grant_type=refresh_token')) {
      const { refresh_token: token } = JSON.parse(String(init?.body));
      this.refreshed.push(token);
      if (token !== this.current) {
        this.reused.push(token);
        this.current = null;
        return json({ code: 'refresh_token_already_used', error_code: 'refresh_token_already_used', message: 'Invalid Refresh Token: Already Used' }, 400);
      }
      return json(this.issue('rotated'));
    }
    if (url.includes('/token?grant_type=pkce')) {
      this.exchanged += 1;
      if (this.exchangeBroken) return new Response('null', { status: 200, headers: { 'content-type': 'application/json' } });
      return json(this.issue('login'));
    }
    if (url.includes('/rest/v1/user_profiles')) {
      if (this.profileFails) return json({ message: 'timeout' }, 500);
      const profile = this.withdrawn ? { deleted_at: '2026-01-01T00:00:00Z' } : null;
      const single = new Headers(init?.headers).get('accept')?.includes('pgrst.object');
      return json(single ? profile ?? {} : profile);
    }
    if (url.includes('/rest/v1/rpc/get_required_agreement_status')) {
      this.agreementTokens.push((new Headers(init?.headers).get('authorization') ?? '').replace(/^Bearer\s+/i, ''));
      return agreementReply(this.agreement, subjectOf(init));
    }
    if (url.includes('/auth/v1/user')) return json(session('unused', nowSeconds() + 3600).user);
    if (url.includes('/auth/v1/logout')) this.logoutScopes.push(new URL(url).searchParams.get('scope'));
    if (url.includes('/auth/v1/logout')) return this.logoutStatus === 204 ? new Response(null, { status: 204 }) : json({ message: 'down' }, this.logoutStatus);
    return json({}, 404);
  };

  private issue(kind: string) {
    this.sequence += 1;
    this.current = `${kind}-${this.sequence}`;
    return session(this.current, nowSeconds() + 3600, { padding: this.padding });
  }
}
