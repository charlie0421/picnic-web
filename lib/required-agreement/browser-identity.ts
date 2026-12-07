'use client';

/**
 * 동의 화면의 브라우저 신원 (PICNIC-3353).
 *
 * 저장된 세션을 읽기만 한다. 세션을 만들거나 지우지 않는다(본인 탈퇴 성공 뒤의
 * clearSessionIfCurrent 만 예외). key 는 `사용자:session_id` 라 같은 사용자의 새 로그인도
 * 다른 신원이다. 토큰 갱신은 같은 세션이라 key 가 바뀌지 않는다.
 */
import {
  accessTokenOf,
  expiredSharedCookie,
  isCookieOf,
  parseCookiePairs,
  resolveSessionCookies,
  serializeCookie,
  sessionKeyOf,
  sharedCookieDomain,
} from '@/lib/supabase/session-cookies';
import type { AgreementIdentity } from './client';
import { decodeJwtClaims } from './contract';

export interface BrowserAgreementIdentity extends AgreementIdentity {
  /** 본인 탈퇴 요청에 싣는 session_id 클레임. 없으면 탈퇴를 요청하지 않는다. */
  sessionId: string | null;
  /** 계정 이메일. */
  email: string | null;
  /**
   * 화면에 보여 줄 계정 이름. 이메일, 없으면 user_metadata 의 이름, 둘 다 없으면 `제공자 · id 앞 8자`.
   * identityFromSession 은 늘 값을 채운다. 다른 곳에서 만든 신원을 위해 null 을 남긴다.
   * 이메일·이름이 없는 소셜 로그인 계정도 어느 계정인지 보이게 한다. key 에는 쓰지 않는다.
   */
  accountLabel: string | null;
}

/** 이메일이 없을 때 이름으로 쓰는 user_metadata 키. 앞의 것이 우선이다. */
const LABEL_METADATA_KEYS = ['name', 'full_name', 'nickname', 'preferred_username', 'user_name'] as const;
/** 긴 이름이 화면 배치를 깨지 않도록 자르는 길이(코드 포인트). */
const ACCOUNT_LABEL_MAX = 80;
/**
 * 보이는 글자가 없는 값을 가리는 문자: 서식(Cf)·제어(Cc)·기본 무시 문자(한글 채움 U+3164 등)·공백·점자 빈칸.
 * tsconfig 의 es5 대상은 u 플래그 리터럴을 막아 생성자로 만든다. 유니코드 속성을 모르는 브라우저에서는
 * 생성자가 던진다. 모듈 로드가 깨지면 동의 화면이 열리지 않으므로 처음 쓸 때 만들고, 실패하면 trim 결과만 본다.
 */
let invisibleChars: RegExp | null | undefined;
function invisibleCharsPattern(): RegExp | null {
  if (invisibleChars === undefined) {
    try {
      invisibleChars = new RegExp('[\\p{Cf}\\p{Cc}\\p{Default_Ignorable_Code_Point}\\s\\u2800]', 'gu');
    } catch {
      invisibleChars = null;
    }
  }
  return invisibleChars;
}

/** 대체 이름에 쓰는 제공자 표시 이름. 목록에 없는 제공자 문자열은 보여 주지 않는다. */
const PROVIDER_NAMES: Record<string, string> = { google: 'Google', apple: 'Apple', kakao: 'Kakao', wechat: 'WeChat' };

/** user_metadata 에서 보이는 글자가 있는 첫 이름. 없으면 null. */
function metadataNameOf(metadata: unknown): string | null {
  if (typeof metadata !== 'object' || metadata === null) return null;
  for (const name of LABEL_METADATA_KEYS) {
    const raw = (metadata as Record<string, unknown>)[name];
    const value = typeof raw === 'string' ? raw.trim() : '';
    // 서로게이트 쌍을 가르지 않도록 코드 포인트로 자른다.
    const shown = Array.from(value).slice(0, ACCOUNT_LABEL_MAX).join('');
    // 자른 뒤의 값으로 판정한다. 앞부분이 U+200B 등으로 차 있으면 보이는 글자가 잘려 나간다.
    // 판정에만 쓰고 표시값은 두어 이름 속 ZWJ 를 지킨다.
    const pattern = invisibleCharsPattern();
    if (!(pattern ? shown.replace(pattern, '') : shown)) continue;
    return shown;
  }
  return null;
}

/**
 * 화면에 보여 줄 계정 이름. 이메일, user_metadata 의 이름, `제공자 · id 앞 8자` 순서다.
 * 운영에는 이메일도 이름도 없는 Apple 계정이 있어, 탈퇴 확인에서 대상 계정을 밝히려고 늘 값을 만든다.
 */
function accountLabelOf(email: string | null, metadata: unknown, provider: unknown, userId: string): string {
  if (email) return email;
  const name = metadataNameOf(metadata);
  if (name) return name;
  const id8 = userId.slice(0, 8);
  const providerName =
    typeof provider === 'string' && Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, provider)
      ? PROVIDER_NAMES[provider]
      : null;
  return providerName ? `${providerName} · ${id8}` : `ID ${id8}`;
}

/** app_metadata.provider 값. 객체가 아니면 undefined. */
function providerOf(appMetadata: unknown): unknown {
  return typeof appMetadata === 'object' && appMetadata !== null
    ? (appMetadata as Record<string, unknown>).provider
    : undefined;
}

type AuthClient = {
  getSession(): Promise<{ data: { session: unknown }; error: unknown }>;
};

async function browserAuth(): Promise<AuthClient> {
  // 사전 렌더링에서 브라우저 클라이언트를 만들지 않도록 호출 시점에 불러온다.
  const { createBrowserSupabaseClient } = await import('@/lib/supabase/client');
  return createBrowserSupabaseClient().auth as unknown as AuthClient;
}

/** 저장된 세션 객체를 신원으로 바꾼다. 형식이 맞지 않거나 사용자가 서로 다르면 null. */
export function identityFromSession(session: unknown): BrowserAgreementIdentity | null {
  if (typeof session !== 'object' || session === null) return null;
  const value = session as {
    access_token?: unknown;
    user?: { id?: unknown; email?: unknown; user_metadata?: unknown; app_metadata?: unknown };
  };
  const accessToken = value.access_token;
  if (typeof accessToken !== 'string' || accessToken.length === 0) return null;
  const claims = decodeJwtClaims(accessToken);
  const sub = typeof claims?.sub === 'string' ? claims.sub : null;
  const userId = typeof value.user?.id === 'string' ? value.user.id : sub;
  if (!userId) return null;
  // 세션 사용자와 토큰 주체가 다르면 어느 쪽도 믿지 않는다.
  if (sub !== null && sub !== userId) return null;
  const sessionId = typeof claims?.session_id === 'string' && claims.session_id ? claims.session_id : null;
  // session_id 가 없으면 토큰마다 다른 신원으로 본다. 상태가 다른 세션으로 새지 않는다.
  const key = `${userId}:${sessionId ?? `token:${accessToken}`}`;
  const email = typeof value.user?.email === 'string' && value.user.email ? value.user.email : null;
  // 세션 사용자의 제공자가 없으면(토큰만 있는 경우 등) 토큰 클레임에서 읽는다.
  const sessionProvider = providerOf(value.user?.app_metadata);
  const provider = typeof sessionProvider === 'string' ? sessionProvider : providerOf(claims?.app_metadata);
  const accountLabel = accountLabelOf(email, value.user?.user_metadata, provider, userId);
  return { key, userId, accessToken, sessionId, email, accountLabel };
}

/** 세션 읽기 기한. 전송 기한은 RPC 를 보낸 뒤에야 시작하므로 그 앞 단계도 따로 막는다. */
const SESSION_READ_TIMEOUT_MS = 10_000;

/** auth-js getSession 은 초기화·토큰 갱신을 기한 없이 기다릴 수 있다. 기한이 지나면 읽기 실패로 던진다. */
function getSessionWithDeadline(): ReturnType<AuthClient['getSession']> {
  return new Promise((resolve, reject) => {
    // 늦게 도착한 결과는 이미 끝난 Promise 라 버려진다.
    const timer = setTimeout(() => reject(new Error('BROWSER_SESSION_UNAVAILABLE')), SESSION_READ_TIMEOUT_MS);
    browserAuth()
      .then((auth) => auth.getSession())
      .then(
        (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
  });
}

/**
 * 지금 브라우저에 저장된 세션의 신원. 세션이 없으면 null.
 * 세션 없이 오류만 오면(갱신 일시 장애 등) 로그아웃으로 단정하지 않고 던진다.
 * 10초 안에 읽지 못해도 같은 오류로 던진다.
 */
export async function readBrowserIdentity(): Promise<BrowserAgreementIdentity | null> {
  const { data, error } = await getSessionWithDeadline();
  const session = data?.session ?? null;
  if (!session) {
    if (error) throw new Error('BROWSER_SESSION_UNAVAILABLE');
    return null;
  }
  return identityFromSession(session);
}

/**
 * cleared: 그 신원의 로그인 쿠키를 지웠다. empty: 로그인 쿠키가 없다.
 * other: 다른 신원(다른 사용자 또는 같은 사용자의 다른 세션)이라 지우지 않았다.
 * unreadable: 저장된 세션을 읽지 못해 지우지 않았다.
 */
export type SessionClearResult = 'cleared' | 'empty' | 'other' | 'unreadable';

/**
 * 저장된 세션이 아직 key 의 세션일 때만 이 브라우저의 로그인 쿠키를 지운다(본인 탈퇴 성공 뒤).
 * 읽기·대조·지우기를 한 동기 단계에서 한다. SDK signOut 은 대조 뒤 기다리는 사이 다른 탭이
 * 로그인하면 그 세션을 지운다. 검증값(code-verifier)은 두어 다른 탭의 로그인을 끊지 않는다.
 * 메모리의 SDK 상태는 따로 정리하지 않는다. 호출자가 곧 하드 이동한다. 던지지 않는다.
 */
export function clearSessionIfCurrent(key: string): SessionClearResult {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!supabaseUrl || typeof document === 'undefined') return 'unreadable';
    const sessionKey = sessionKeyOf(supabaseUrl);
    const pairs = parseCookiePairs(document.cookie);
    const names = new Set(pairs.map((pair) => pair.name).filter((name) => isCookieOf(name, sessionKey)));
    if (names.size === 0) return 'empty';
    // SDK·미들웨어와 같은 사본을 고른다(session-cookies.ts).
    const accessToken = accessTokenOf(resolveSessionCookies(pairs), sessionKey);
    const stored = accessToken ? identityFromSession({ access_token: accessToken }) : null;
    if (!stored) return 'unreadable';
    if (stored.key !== key) return 'other';
    const secure = window.location.protocol === 'https:';
    const shared = sharedCookieDomain(window.location.hostname) !== null;
    // 사본이 겹쳤을 수 있어 그 세션 이름의 쿠키를 모두, 호스트 전용과 `.picnic.fan` 범위에서 지운다.
    names.forEach((name) => {
      document.cookie = serializeCookie({
        name,
        value: '',
        options: { path: '/', maxAge: 0, sameSite: 'lax', ...(secure ? { secure: true } : {}) },
      });
      if (shared) document.cookie = expiredSharedCookie(name);
    });
    return 'cleared';
  } catch {
    return 'unreadable';
  }
}
