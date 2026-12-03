/**
 * 로그인 쿠키의 범위와 중복.
 *
 * 로그인 쿠키(`sb-<project>-auth-token`, 길면 조각 `.0`·`.1`…)는 **호스트 전용으로만 쓴다.**
 * 예전 코드는 `/api/auth/callback` 과 서버 클라이언트가 `Domain=.picnic.fan` 으로, middleware 와 브라우저가
 * 호스트 전용으로 썼다. 브라우저는 범위가 다른 같은 이름의 쿠키를 따로 보관하고 함께 보낸다. 읽는 쪽마다 다른 사본을
 * 골라 지난 refresh token 을 다시 쓰면 Supabase 가 세션을 폐기하고, 그 뒤로 로그인이 끝까지 되지 않는다(2026-11-25, 11-30).
 *
 * 지키는 규칙
 * - 읽기: 두 사본이 있으면 **가장 최근에 발급된 세션 하나**를 모든 곳이 똑같이 고른다(`resolveSessionCookies`).
 *   자격 정보는 첫 조각에 온전히 있으므로, 뒷조각이 없거나 다른 세션의 것이어도 읽는다. 조각은 하나씩 쓰이고 여러 탭과
 *   응답이 동시에 쓰므로, 어떤 순서로 섞여도 마지막에 쓰인 첫 조각의 세션이 남아야 한다.
 * - 쓰기: 호스트 전용으로 쓰고, 같은 이름의 `.picnic.fan` 사본을 만료시킨다. 조각 일부만 바뀌어도 전부 다시 쓴다.
 *   바뀌지 않은 조각이 `.picnic.fan` 사본에만 있을 수 있기 때문이다.
 * - 정리: 따로 하지 않는다. 사본이 남아 있어도 모두가 같은 것을 고르므로 해롭지 않다. 세션을 실제로 쓸 때(갱신·로그인·로그아웃)
 *   함께 만료시킨다. 정리만 하려고 세션을 다시 쓰면 그사이 다른 탭이나 응답이 갱신한 세션을 옛 값으로 덮을 수 있다.
 * - 지우기: middleware 와 API 는 갱신에 실패했다고 세션을 지우지 않는다. 미리 읽기(prefetch) 응답이 늦게 도착하면
 *   그사이 다른 탭이 한 로그인을 지운다. 폐기된 세션은 브라우저 클라이언트가 지운다. 탈퇴 차단과 로그아웃은 명시적으로 지운다.
 *
 * 이 파일은 middleware(edge)·서버·브라우저가 함께 쓴다. 한 환경에만 있는 API 를 쓰지 않는다.
 */
import type { CookieOptions } from '@supabase/ssr';

export const SHARED_COOKIE_DOMAIN = '.picnic.fan';

const SESSION_NAME = /^(sb-.+?-auth-token)(?:\.(?:0|[1-9]\d*))?$/;
/** PKCE 검증값: `-code-verifier`, `-flow-<id>-code-verifier`, `-flows-code-verifier` 와 그 조각 */
const VERIFIER_NAME = /^sb-.+-auth-token-(?:.*-)?code-verifier(?:\.\d+)?$/;
/** 요청마다 하는 일의 상한. 브라우저는 사본을 둘까지만 만든다. 더 구체적인 경로의 쿠키가 앞에 오므로 뒤의 것을 본다. */
const MAX_COPIES = 4;
const MAX_CHUNKS = 12;
const MAX_TAILS = 64;
/** @supabase/ssr 의 기본 쿠키 옵션 */
const DEFAULT_OPTIONS: CookieOptions = { path: '/', sameSite: 'lax', httpOnly: false, maxAge: 400 * 24 * 60 * 60 };

export type CookiePair = { name: string; value: string; raw: string };
export type CookieWrite = { name: string; value: string; options?: CookieOptions };

export type SessionCookies = {
  /** 고른 세션의 쿠키. 이름마다 하나다. */
  values: Map<string, string>;
  /** 고른 쿠키의 원본. 요청 헤더를 다시 만들 때 쓴다. */
  kept: Set<CookiePair>;
  /** 요청에 실린 모든 로그인 쿠키 이름 */
  names: Set<string>;
  /** 고르지 않은 사본이나 남은 조각이 있으면 true */
  stale: boolean;
};

export const isSessionCookie = (name: string) => SESSION_NAME.test(name);
/** 이 세션 이름의 쿠키인가(조각 포함) */
export const isCookieOf = (name: string, key: string) => SESSION_NAME.exec(name)?.[1] === key;
export const isVerifierCookie = (name: string) => VERIFIER_NAME.test(name);

/** 예전 코드가 로그인 쿠키를 쓰던 공유 도메인. 우리 도메인이 아니면 null(로컬, *.vercel.app). */
export function sharedCookieDomain(host: string | null | undefined): string | null {
  return /^(?:[a-z0-9-]+\.)*picnic\.fan(?::\d+)?$/.test((host ?? '').toLowerCase()) ? SHARED_COOKIE_DOMAIN : null;
}

/** Next `RequestCookies` 와 같은 규칙으로 나눈다. 다만 같은 이름을 합치지 않는다. */
export function parseCookiePairs(header: string | null | undefined): CookiePair[] {
  const pairs: CookiePair[] = [];
  for (const raw of (header ?? '').split(/; */)) {
    const at = raw.indexOf('=');
    if (at < 1) continue;
    try {
      pairs.push({ name: raw.slice(0, at), value: decodeURIComponent(raw.slice(at + 1)), raw });
    } catch {
      // 깨진 % 표기는 Next 처럼 버린다
    }
  }
  return pairs;
}

type Session = {
  expiry: number;
  refreshToken: string;
  /** 사용자 정보가 access token 과 같은 계정의 것이다. 계정의 번호는 첫 조각에, 로그인 수단의 계정 번호는 뒷조각에 있다. */
  sameAccount: boolean;
  /** 사용자 정보가 access token 이 말하는 것과 글자까지 같다. 여러 뒷조각 가운데 고르는 데만 쓴다. */
  consistent: boolean;
};

/** 쿠키 값을 글자로 푼다. 잘린 값이면 풀리는 데까지만 푼다. 값을 믿지 않으며 던지지 않는다. */
function decodeValue(text: string): string {
  if (!text.startsWith('base64-')) return text;
  try {
    const body = text.slice(7).replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(body.slice(0, body.length % 4 === 1 ? -1 : undefined));
    return new TextDecoder('utf-8').decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return '';
  }
}

/** access token 이 말하는 것. 읽을 수 없으면 던진다. */
const claimsOf = (accessToken: string): Record<string, unknown> => JSON.parse(decodeValue(`base64-${accessToken.split('.')[1]}`));

/** SDK 가 쿠키에 쓰는 것과 같은 표기 */
function encodeValue(value: unknown): string {
  const base64 = btoa(Array.from(new TextEncoder().encode(JSON.stringify(value)), (byte) => String.fromCharCode(byte)).join(''));
  return `base64-${base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** 온전한 세션이면 자격 정보, 아니면 null. */
function readSession(text: string): Session | null {
  try {
    const session = JSON.parse(decodeValue(text));
    if (typeof session?.access_token !== 'string' || typeof session?.refresh_token !== 'string') return null;
    const claims = claimsOf(session.access_token);
    const identities: { user_id?: unknown }[] = Array.isArray(session.user?.identities) ? session.user.identities : [];
    const sameAccount = claims.sub === session.user?.id && identities.every((identity) => identity?.user_id === claims.sub);
    return {
      expiry: Number.isFinite(session.expires_at) ? session.expires_at : 0,
      refreshToken: session.refresh_token,
      sameAccount,
      consistent: sameAccount && JSON.stringify(claims.user_metadata) === JSON.stringify(session.user?.user_metadata),
    };
  } catch {
    return null;
  }
}

/**
 * 세션의 첫 조각인가. GoTrue 의 응답은 access token 이 맨 앞이고 만료 시각과 refresh token 이 `user` 앞에 온다.
 * 사용자가 정하는 글자 안의 따옴표는 JSON 에서 `\\"` 라 아래의 검사에 걸리지 않는다. 읽을 수 없는 쓰레기 값은 세션이 아니다.
 */
function isSessionStart(text: string): boolean {
  return decodeValue(text).startsWith('{"access_token":"');
}

/** 첫 조각 하나에 **온전히** 들어 있는 자격 정보(access token, 만료 시각, refresh token). 하나라도 없으면 null. */
function credentialsIn(text: string): { access_token: string; expires_at: number; refresh_token: string } | null {
  const head = decodeValue(text);
  const access = /"access_token":"([^"\\]+)"/.exec(head);
  const expires = /"expires_at":(\d+)[,}]/.exec(head);
  const refresh = /"refresh_token":"([^"\\]+)"/.exec(head);
  return access && expires && refresh ? { access_token: access[1], expires_at: Number(expires[1]), refresh_token: refresh[1] } : null;
}

/**
 * 첫 조각만으로 읽은 세션. 이어 읽을 뒷조각이 없을 때 쓴다(없거나, 다른 세션의 것이다). 사용자 정보는 access token 에서 온다.
 * 조각 없는 쿠키처럼 보이게 한다. 다음에 세션을 쓸 때 온전한 값으로 바뀐다.
 */
function sessionOfHead(base: string, head: CookiePair): { pair: CookiePair; expiry: number } | null {
  const credentials = isSessionStart(head.value) ? credentialsIn(head.value) : null;
  if (!credentials) return null;
  try {
    const { sub, aud, role, email, phone, is_anonymous, app_metadata = {}, user_metadata = {} } = claimsOf(credentials.access_token);
    if (typeof sub !== 'string') return null;
    const user = { id: sub, aud, role, email, phone, is_anonymous, app_metadata, user_metadata };
    const value = encodeValue({ ...credentials, token_type: 'bearer', expires_in: 3600, user });
    return { pair: { name: base, value, raw: `${base}=${value}` }, expiry: credentials.expires_at };
  } catch {
    return null;
  }
}

/**
 * 첫 조각 뒤에 이어 온전한 세션이 되는 뒷조각을 찾는다. 같은 번째끼리 이은 것을 먼저 본다.
 * 다른 계정의 뒷조각은 이어지더라도 쓰지 않는다. 같은 계정의 것이 여럿이면 사용자 정보가 access token 과 같은 것을 고른다.
 */
function completeChunks(chunks: CookiePair[][], copy: number): { pairs: CookiePair[]; session: Session } | null {
  let found: { pairs: CookiePair[]; session: Session } | null = null;
  /** 더 볼 것이 없으면 true */
  const consider = (pairs: CookiePair[]): boolean => {
    const session = readSession(pairs.map((pair) => pair.value).join(''));
    if (!session?.sameAccount) return false;
    if (!found || session.consistent) found = { pairs, session };
    return session.consistent;
  };
  const same: CookiePair[] = [];
  for (const chunk of chunks) {
    const pair = chunk.length === 1 ? chunk[0] : chunk[copy];
    if (!pair) break;
    same.push(pair);
    if (consider(same.slice())) return found;
  }
  let budget = MAX_TAILS;
  const walk = (pairs: CookiePair[]): boolean =>
    (chunks[pairs.length] ?? []).some((pair) => {
      budget -= 1;
      return budget >= 0 && (consider([...pairs, pair]) || walk([...pairs, pair]));
    });
  walk([chunks[0][copy]]);
  return found;
}

/**
 * 한 세션 이름에 대해 가능한 사본을 모두 보고 가장 최근에 발급된 것을 고른다.
 *
 * 자격 정보는 첫 조각에 온전히 들어 있다(access token 이 2,200자보다 길지 않으면. 2026-12-01 운영의 추정 최대는 1,600자다).
 * 그래서 **첫 조각이 곧 어느 세션인지**이고, 뒷조각은 이어서 읽히면 쓰고 아니면 없어도 된다. 같은 세션을 갱신하면 뒷조각이
 * 그대로라 한 범위에만 있을 수 있고, 다른 탭이나 응답이 그사이 쓴 것일 수도 있기 때문이다. 겹친 사본 가운데 하나라도 자격 정보가 걸쳐 있으면 어느 것이 최근인지 정할 수 없어 고르지 않는다.
 *
 * 만료 시각이 같으면 나중 것(더 늦게 만든 쿠키)이다. 한 세션이 같은 초에 두 번 갱신되는 일은 없다 —
 * auth-js 는 만료 90초 전부터만 갱신하고, 동시에 갱신한 요청에는 GoTrue 가 같은 토큰을 준다.
 */
function pickSession(base: string, copies: Map<string, CookiePair[]>): CookiePair[] | null {
  let best: { pairs: CookiePair[]; expiry: number } | null = null;
  const consider = (pairs: CookiePair[], { expiry }: { expiry: number }) => {
    if (!best || expiry >= best.expiry) best = { pairs, expiry };
  };
  for (const pair of (copies.get(base) ?? []).slice(-MAX_COPIES)) {
    const session = readSession(pair.value);
    if (session) consider([pair], session);
  }

  const chunks: CookiePair[][] = [];
  for (let chunk = copies.get(`${base}.0`); chunk && chunks.length < MAX_CHUNKS; chunk = copies.get(`${base}.${chunks.length}`)) {
    chunks.push(chunk.slice(-MAX_COPIES));
  }
  const heads = chunks[0] ?? [];
  if (chunks.some((chunk) => chunk.length > 1) && heads.some((head) => isSessionStart(head.value) && !credentialsIn(head.value))) return null;
  heads.forEach((head, copy) => {
    const complete = completeChunks(chunks, copy);
    if (complete) return consider(complete.pairs, complete.session);
    const alone = sessionOfHead(base, head);
    if (alone) consider([alone.pair], alone);
  });
  return (best as { pairs: CookiePair[] } | null)?.pairs ?? null;
}

export function resolveSessionCookies(pairs: CookiePair[]): SessionCookies {
  const groups = new Map<string, Map<string, CookiePair[]>>();
  for (const pair of pairs) {
    const base = SESSION_NAME.exec(pair.name)?.[1];
    if (!base) continue;
    const copies = groups.get(base) ?? new Map<string, CookiePair[]>();
    copies.set(pair.name, [...(copies.get(pair.name) ?? []), pair]);
    groups.set(base, copies);
  }
  const result: SessionCookies = { values: new Map(), kept: new Set(), names: new Set(), stale: false };
  groups.forEach((copies, base) => {
    let total = 0;
    copies.forEach((list, name) => {
      result.names.add(name);
      total += list.length;
    });
    const picked = pickSession(base, copies);
    // 읽을 수 있는 것이 없을 때: 겹치지 않았으면 손대지 않고, 겹쳤으면 어느 것도 쓰지 않는다(이어 붙이면 다른 세션이 될 수 있다).
    const chosen = picked ?? (total === copies.size ? Array.from(copies.values()).flat() : []);
    for (const pair of chosen) {
      result.values.set(pair.name, pair.value);
      result.kept.add(pair);
    }
    // 받은 그대로가 아니면(사본이나 조각이 남거나, 첫 조각만으로 읽었으면) 넘기는 헤더를 다시 만든다
    if (chosen.length !== total || chosen.some((pair) => !pairs.includes(pair))) result.stale = true;
  });
  return result;
}

/** @supabase/supabase-js 가 쓰는 세션 이름: `sb-<호스트의 첫 마디>-auth-token` */
export const sessionKeyOf = (supabaseUrl: string) => `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;

/** 쿠키 값(조각이면 이어 붙인 것)에서 세션 이름 하나의 세션을 읽는다. */
function sessionOf(values: Map<string, string>, key: string): Record<string, unknown> | null {
  let text = values.get(key) ?? '';
  for (let index = 0; !values.has(key) && values.has(`${key}.${index}`); index += 1) text += values.get(`${key}.${index}`);
  try {
    const session = JSON.parse(decodeValue(text));
    return typeof session?.access_token === 'string' ? session : null;
  } catch {
    return null;
  }
}

/** access token 이 말하는 계정. 읽을 수 없으면 null. */
function accountOf(values: Map<string, string>, key: string): string | null {
  try {
    const token = sessionOf(values, key)?.access_token as string;
    const { sub } = claimsOf(token);
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

/**
 * 같은 계정의 갱신에서 남는 이름의 삭제를 뺀다(브라우저). 남는 이름은 앞서 읽은 것이라, 그사이 다른 탭이 마친 로그인이
 * 그 이름에 있을 수 있다. 남겨 두어도 더 오래된 사본이라 고르지 않는다. 다른 계정으로 바뀔 때와 로그아웃에서는 지운다.
 */
export function withoutObsoleteNames(session: SessionCookies, cookies: CookieWrite[]): CookieWrite[] {
  const live = cookies.filter((cookie) => isSessionCookie(cookie.name) && cookie.value);
  const key = live.length > 0 ? SESSION_NAME.exec(live[0].name)![1] : null;
  const account = key && accountOf(new Map(live.map(({ name, value }): [string, string] => [name, value])), key);
  if (!key || !account || accountOf(session.values, key) !== account) return cookies;
  return cookies.filter((cookie) => cookie.value || !isCookieOf(cookie.name, key));
}

/** 고른 세션의 access token. 세션 이름 하나만 본다. */
export const accessTokenOf = (session: SessionCookies, key: string): string | null =>
  (sessionOf(session.values, key)?.access_token as string | undefined) ?? null;

export function serializeCookie({ name, value, options = {} }: CookieWrite): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? '/'}`];
  if (options.domain) parts.push(`Domain=${options.domain}`);
  if (typeof options.maxAge === 'number') parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  if (options.expires) parts.push(`Expires=${new Date(options.expires).toUTCString()}`);
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  const sameSite = options.sameSite === true ? 'strict' : options.sameSite;
  if (sameSite) parts.push(`SameSite=${sameSite[0].toUpperCase()}${sameSite.slice(1)}`);
  return parts.join('; ');
}

/** `.picnic.fan` 사본을 만료시키는 Set-Cookie 한 줄 */
export const expiredSharedCookie = (name: string) =>
  serializeCookie({ name, value: '', options: { path: '/', domain: SHARED_COOKIE_DOMAIN, maxAge: 0, sameSite: 'lax' } });

const hostOnly = ({ domain: _domain, ...options }: CookieOptions): CookieOptions => options;

/**
 * 클라이언트가 쓴 것을 실제로 보낼 쿠키로 바꾼다: 호스트 전용 쿠키와, 만료시킬 `.picnic.fan` 사본의 이름(우리 도메인에서만).
 * 새 세션에 없는 조각은 어느 호스트에서나 호스트 전용으로 지운다. 남기면 이전 계정의 자격 정보가 남는다.
 */
export function planSessionCookies(
  session: SessionCookies,
  writes: CookieWrite[],
  host: string | null | undefined,
  secure: boolean,
): { cookies: CookieWrite[]; expireShared: string[] } {
  const shared = sharedCookieDomain(host) !== null;
  const secured: CookieOptions = secure && shared ? { secure: true } : {};
  const asWritten = writes.map((write) => ({ ...write, options: { ...hostOnly(write.options ?? {}), ...secured } }));
  const cookies = asWritten.filter((write) => !isSessionCookie(write.name));
  const expireShared = new Set(cookies.filter((write) => isVerifierCookie(write.name)).map((write) => write.name));
  const sessionWrites = asWritten.filter((write) => isSessionCookie(write.name));
  if (sessionWrites.length === 0) return { cookies, expireShared: shared ? Array.from(expireShared) : [] };

  // 쓴 세션과 이름이 같은 것만 다룬다. 다른 프로젝트 이름의 쿠키는 건드리지 않는다.
  const bases = new Set(sessionWrites.map((write) => SESSION_NAME.exec(write.name)![1]));
  const mine = (name: string) => bases.has(SESSION_NAME.exec(name)![1]);
  const final = new Map(Array.from(session.values).filter(([name]) => mine(name)));
  const options = new Map<string, CookieOptions>();
  for (const write of sessionWrites) {
    options.set(write.name, write.options);
    if (write.value) final.set(write.name, write.value);
    else final.delete(write.name);
  }
  const liveOptions = sessionWrites.find((write) => write.value)?.options ?? DEFAULT_OPTIONS;
  const names = new Set([...Array.from(session.names).filter(mine), ...sessionWrites.map((write) => write.name)]);
  // 새 값을 모두 쓴 뒤에 남는 이름을 지운다. 먼저 지우면 그사이 나간 요청에는 `.picnic.fan` 의 옛 사본만 실린다.
  names.forEach((name) => {
    expireShared.add(name);
    if (final.has(name)) cookies.push({ name, value: final.get(name)!, options: options.get(name) ?? liveOptions });
  });
  names.forEach((name) => {
    if (!final.has(name)) cookies.push({ name, value: '', options: { ...liveOptions, ...options.get(name), maxAge: 0 } });
  });
  return { cookies, expireShared: shared ? Array.from(expireShared) : [] };
}

type CookieResponse = { headers: Headers; cookies: { set(cookie: { name: string; value: string } & CookieOptions): unknown } };

/**
 * 클라이언트가 쓰려는 것에서 쓰지 않을 것을 뺀다.
 * - 검증값(`verifier`): 'keep' 은 아무것도 쓰지 않고, 'no-removal' 은 지우지만 않는다. 검증값은 코드 교환만 지울 수 있다 —
 *   갱신에 실패한 세션을 지우면서 함께 지우면(auth-js `_removeSession`), 다른 탭에서 진행 중인 로그인이 끝나지 못한다.
 * - 세션(`keepSession`): 새 세션을 쓰면서 남는 조각을 지우는 것만 두고, 지우기만 하는 것은 뺀다(위의 "지우기").
 */
export function filterCookieWrites(
  list: CookieWrite[],
  { verifier, keepSession = false }: { verifier?: 'keep' | 'no-removal'; keepSession?: boolean },
): CookieWrite[] {
  const renews = list.some((write) => isSessionCookie(write.name) && write.value);
  return list.filter((write) => {
    if (isVerifierCookie(write.name)) return !(verifier === 'keep' || (verifier === 'no-removal' && !write.value));
    return !(keepSession && !renews && isSessionCookie(write.name));
  });
}

/**
 * 요청 하나의 로그인 쿠키. `cookies` 를 createServerClient 에 넘기고, 응답을 만든 뒤 `applyTo` 를 한 번 부른다.
 *
 * - `background`: 사용자가 시키지 않은 일(middleware 의 갱신). 검증값을 건드리지 않고, 갱신 실패로 세션을 지우지 않는다.
 * - `hideSession`: 지금 세션을 클라이언트에 보이지 않는다. 코드 교환에 쓴다. createServerClient 는 만들자마자
 *   저장된 세션을 읽고(`_emitInitialSession`) 만료됐으면 교환과 동시에 갱신한다. 곧 바뀔 세션의 갱신 결과가
 *   새 로그인과 섞이지 않게 한다. 받은 사본은 새 세션을 쓸 때 모두 지워진다.
 */
export function createSessionCookieStore(
  header: string | null | undefined,
  host: string | null | undefined,
  { background = false, hideSession = false, secure = false }: { background?: boolean; hideSession?: boolean; secure?: boolean } = {},
) {
  const pairs = parseCookiePairs(header);
  const resolved = resolveSessionCookies(pairs);
  const session: SessionCookies = hideSession ? { ...resolved, values: new Map() } : resolved;
  const writes = new Map<string, CookieWrite>();
  let verifiersKept = false;
  return {
    cookies: {
      getAll(): { name: string; value: string }[] {
        const current = new Map<string, string>();
        for (const pair of pairs) if (!isSessionCookie(pair.name)) current.set(pair.name, pair.value);
        session.values.forEach((value, name) => current.set(name, value));
        writes.forEach((write) => {
          if (write.value) current.set(write.name, write.value);
          else current.delete(write.name);
        });
        return Array.from(current, ([name, value]) => ({ name, value }));
      },
      setAll(list: CookieWrite[]): void {
        const accepted = filterCookieWrites(list, { verifier: background || verifiersKept ? 'keep' : undefined, keepSession: background });
        for (const write of accepted) writes.set(write.name, write);
      },
    },
    /** 이 뒤로는 검증값을 건드리지 않는다. 코드 교환 뒤의 signOut 은 다른 탭에서 진행 중인 로그인의 검증값까지 지운다. */
    keepVerifiers(): void {
      verifiersKept = true;
    },
    /** 이 클라이언트의 세션을 모두 지운다(받은 사본과 방금 쓴 것). 다른 프로젝트의 세션은 두고 간다. */
    clearSession(supabaseUrl: string): void {
      const key = sessionKeyOf(supabaseUrl);
      for (const name of [...Array.from(session.names), ...Array.from(writes.keys())]) {
        if (isCookieOf(name, key)) writes.set(name, { name, value: '', options: { ...DEFAULT_OPTIONS, maxAge: 0 } });
      }
    },
    /** 사본이 겹쳐 온 요청이면 고른 것만 남긴 Cookie 헤더, 아니면 null(그대로 넘긴다). */
    requestHeader(): string | null {
      if (!session.stale) return null;
      const others = pairs.filter((pair) => !isSessionCookie(pair.name) || session.kept.has(pair));
      const made = Array.from(session.kept).filter((pair) => !pairs.includes(pair));
      return [...others, ...made].map((pair) => pair.raw).join('; ');
    },
    /** 응답에 쓴다. ResponseCookies 는 이름마다 하나만 담으므로 만료 줄은 모든 `cookies.set` 뒤에 직접 덧붙인다. */
    applyTo(response: CookieResponse, extra: CookieOptions = {}): void {
      const plan = planSessionCookies(session, Array.from(writes.values()), host, secure);
      for (const { name, value, options } of plan.cookies) response.cookies.set({ ...extra, ...options, name, value });
      for (const name of plan.expireShared) response.headers.append('set-cookie', expiredSharedCookie(name));
    },
  };
}
