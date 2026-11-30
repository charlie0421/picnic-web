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
 * - 쓰기: 호스트 전용으로 쓰고, 같은 이름의 `.picnic.fan` 사본을 만료시킨다. 조각 일부만 바뀌어도 전부 다시 쓴다.
 *   바뀌지 않은 조각이 `.picnic.fan` 사본에만 있을 수 있기 때문이다.
 * - 정리: 세션을 바꾸지 않는 서버 응답은 쿠키를 쓰지 않는다. 늦게 도착한 응답이 그사이 갱신된 세션을 옛 값으로
 *   덮을 수 있다. 남은 사본은 브라우저가 읽는 즉시 정리한다(`browser-session-cookies.ts`).
 * - 지우기: middleware 와 API 는 갱신에 실패했다고 세션을 지우지 않는다. 미리 읽기(prefetch) 응답이 늦게 도착하면
 *   그사이 다른 탭이 한 로그인을 지운다. 폐기된 세션은 브라우저 클라이언트가 지운다. 탈퇴 차단과 로그아웃은 명시적으로 지운다.
 *
 * 이 파일은 middleware(edge)·서버·브라우저가 함께 쓴다. 한 환경에만 있는 API 를 쓰지 않는다.
 */
import type { CookieOptions } from '@supabase/ssr';

export const SHARED_COOKIE_DOMAIN = '.picnic.fan';

const SESSION_NAME = /^(sb-.+-auth-token)(?:\.(0|[1-9]\d*))?$/;
/** PKCE 검증값: `-code-verifier`, `-flow-<id>-code-verifier`, `-flows-code-verifier` 와 그 조각 */
const VERIFIER_NAME = /^sb-.+-auth-token-(?:.*-)?code-verifier(?:\.\d+)?$/;
/** 요청마다 하는 일의 상한. 브라우저는 사본을 둘까지만 만든다. 더 구체적인 경로의 쿠키가 앞에 오므로 뒤의 것을 본다. */
const MAX_COPIES = 4;
const MAX_CHUNKS = 12;
const MAX_MIXED = 64;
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
  /** 고른 세션의 만료 시각(초). 읽을 수 있는 세션이 없으면 -1 */
  expiry: number;
};

export const isSessionCookie = (name: string) => SESSION_NAME.test(name);
export const isVerifierCookie = (name: string) => VERIFIER_NAME.test(name);

/** 예전 코드가 로그인 쿠키를 쓰던 공유 도메인. 우리 도메인이 아니면 null(로컬, *.vercel.app). */
export function sharedCookieDomain(host: string | null | undefined): string | null {
  return /^(?:[a-z0-9-]+\.)*picnic\.fan(?::\d+)?$/.test((host ?? '').toLowerCase()) ? SHARED_COOKIE_DOMAIN : null;
}

export function parseCookiePairs(header: string | null | undefined): CookiePair[] {
  const pairs: CookiePair[] = [];
  for (const part of (header ?? '').split(';')) {
    const raw = part.trim();
    const at = raw.indexOf('=');
    if (at < 1) continue;
    let value = raw.slice(at + 1);
    if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // 깨진 % 표기는 받은 그대로 둔다
    }
    pairs.push({ name: raw.slice(0, at), value, raw });
  }
  return pairs;
}

/** 쿠키 값이 세션이면 만료 시각(초), 아니면 null. 값을 믿지 않으며 던지지 않는다. */
function sessionExpiry(text: string): number | null {
  try {
    let json = text;
    if (text.startsWith('base64-')) {
      const binary = atob(text.slice(7).replace(/-/g, '+').replace(/_/g, '/'));
      json = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
    }
    const session = JSON.parse(json);
    if (typeof session?.access_token !== 'string' || typeof session?.refresh_token !== 'string') return null;
    return Number.isFinite(session.expires_at) ? session.expires_at : 0;
  } catch {
    return null;
  }
}

/**
 * 한 세션 이름에 대해 가능한 사본을 모두 보고 가장 최근에 발급된 것을 고른다.
 *
 * 만료 시각과 토큰은 첫 조각에 있다. 새 사본의 첫 조각과 옛 사본의 뒷조각을 이어도 읽을 수 있는 세션이 될 수 있다.
 * 브라우저는 만든 순서로 보내고 한 사본의 조각은 함께 만들어지므로, 겹친 조각에서 같은 번째는 보통 같은 사본이다.
 * 그래서 같은 번째끼리 이은 것을 먼저 쓰고, 순서가 엇갈린 경우를 위해 섞은 것도 본다. 섞은 것은 시각이 더 늦을 때만 고른다.
 * 어느 쪽이든 토큰은 가장 최근 것이다. 범위를 정확히 아는 브라우저는 섞지 않는다(`browser-session-cookies.ts`).
 */
function pickSession(base: string, copies: Map<string, CookiePair[]>): { pairs: CookiePair[]; expiry: number } | null {
  let best: { pairs: CookiePair[]; expiry: number; whole: boolean } | null = null;
  const consider = (pairs: CookiePair[], whole: boolean) => {
    const expiry = sessionExpiry(pairs.map((pair) => pair.value).join(''));
    // 시각이 같으면 나중 것(더 늦게 만든 쿠키)
    if (expiry !== null && (!best || expiry > best.expiry || (expiry === best.expiry && whole))) best = { pairs, expiry, whole };
  };
  (copies.get(base) ?? []).slice(-MAX_COPIES).forEach((pair) => consider([pair], true));

  const chunks: CookiePair[][] = [];
  for (let chunk = copies.get(`${base}.0`); chunk && chunks.length < MAX_CHUNKS; chunk = copies.get(`${base}.${chunks.length}`)) {
    chunks.push(chunk.slice(-MAX_COPIES));
  }
  for (let copy = 0; copy < Math.max(0, ...chunks.map((chunk) => chunk.length)); copy += 1) {
    const whole: CookiePair[] = [];
    for (const chunk of chunks) {
      const pair = chunk.length === 1 ? chunk[0] : chunk[copy];
      if (!pair) break;
      whole.push(pair);
      consider(whole.slice(), true);
    }
  }
  let budget = chunks.some((chunk) => chunk.length > 1) ? MAX_MIXED : 0;
  const walk = (index: number, head: CookiePair[]) => {
    for (const pair of chunks[index] ?? []) {
      if (budget <= 0) return;
      budget -= 1;
      consider([...head, pair], false);
      walk(index + 1, [...head, pair]);
    }
  };
  walk(0, []);
  return best;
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
  const result: SessionCookies = { values: new Map(), kept: new Set(), names: new Set(), stale: false, expiry: -1 };
  groups.forEach((copies, base) => {
    const picked = pickSession(base, copies);
    let total = 0;
    copies.forEach((list, name) => {
      result.names.add(name);
      total += list.length;
      // 읽을 수 있는 사본이 없으면 손대지 않는다 — 이름마다 마지막 값(Next 의 cookies() 와 같다)
      if (!picked) result.values.set(name, list[list.length - 1].value);
      if (!picked) list.forEach((pair) => result.kept.add(pair));
    });
    result.expiry = Math.max(result.expiry, picked?.expiry ?? -1);
    for (const pair of picked?.pairs ?? []) {
      result.values.set(pair.name, pair.value);
      result.kept.add(pair);
    }
    if (picked && picked.pairs.length !== total) result.stale = true;
  });
  return result;
}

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

/** 클라이언트가 쓴 것을 실제로 보낼 쿠키로 바꾼다: 호스트 전용 쿠키와, 만료시킬 `.picnic.fan` 사본의 이름. */
export function planSessionCookies(
  session: SessionCookies,
  writes: CookieWrite[],
  host: string | null | undefined,
  secure: boolean,
): { cookies: CookieWrite[]; expireShared: string[] } {
  const secured: CookieOptions = secure && sharedCookieDomain(host) ? { secure: true } : {};
  const asWritten = writes.map((write) => ({ ...write, options: { ...hostOnly(write.options ?? DEFAULT_OPTIONS), ...secured } }));
  if (!sharedCookieDomain(host)) return { cookies: asWritten, expireShared: [] };

  const cookies = asWritten.filter((write) => !isSessionCookie(write.name));
  const expireShared = new Set(cookies.filter((write) => isVerifierCookie(write.name)).map((write) => write.name));
  const sessionWrites = asWritten.filter((write) => isSessionCookie(write.name));
  if (sessionWrites.length === 0) return { cookies, expireShared: Array.from(expireShared) };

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
  const liveOptions = sessionWrites.find((write) => write.value)?.options ?? { ...DEFAULT_OPTIONS, ...secured };
  const names = new Set([...Array.from(session.names).filter(mine), ...sessionWrites.map((write) => write.name)]);
  names.forEach((name) => {
    expireShared.add(name);
    cookies.push(
      final.has(name)
        ? { name, value: final.get(name)!, options: options.get(name) ?? liveOptions }
        : { name, value: '', options: { ...liveOptions, ...options.get(name), maxAge: 0 } },
    );
  });
  return { cookies, expireShared: Array.from(expireShared) };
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
        const accepted = background ? filterCookieWrites(list, { verifier: 'keep', keepSession: true }) : list;
        for (const write of accepted) writes.set(write.name, write);
      },
    },
    /** 이 요청의 세션을 모두 지운다(받은 사본과 방금 쓴 것). */
    clearSession(): void {
      for (const name of [...Array.from(session.names), ...Array.from(writes.keys())]) {
        if (isSessionCookie(name)) writes.set(name, { name, value: '', options: { ...DEFAULT_OPTIONS, maxAge: 0 } });
      }
    },
    /** 사본이 겹쳐 온 요청이면 고른 것만 남긴 Cookie 헤더, 아니면 null(그대로 넘긴다). */
    requestHeader(): string | null {
      if (!session.stale) return null;
      return pairs.filter((pair) => !isSessionCookie(pair.name) || session.kept.has(pair)).map((pair) => pair.raw).join('; ');
    },
    /** 응답에 쓴다. ResponseCookies 는 이름마다 하나만 담으므로 만료 줄은 모든 `cookies.set` 뒤에 직접 덧붙인다. */
    applyTo(response: CookieResponse, extra: CookieOptions = {}): void {
      const plan = planSessionCookies(session, Array.from(writes.values()), host, secure);
      for (const { name, value, options } of plan.cookies) response.cookies.set({ ...extra, ...options, name, value });
      for (const name of plan.expireShared) response.headers.append('set-cookie', expiredSharedCookie(name));
    },
  };
}
