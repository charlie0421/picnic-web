import { logSafeError } from '@/utils/log-safe-error';
import type { Database } from '@/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { cookies, headers } from 'next/headers'
import { SupabaseAuthError } from './error'
import { createClient, AuthSessionMissingError } from '@supabase/supabase-js'
import { isVerifierCookie, parseCookiePairs, resolveSessionCookies } from './session-cookies'

export async function createSupabaseServerClient(): Promise<SupabaseClient<Database>> {
  const cookieStore = await cookies()
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set in environment variables.");
  }
  if (!supabaseAnonKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_ANON_KEY is not set in environment variables.");
  }

  // 같은 이름의 로그인 쿠키가 두 벌 오면 cookies() 는 마지막 것을 준다. 어디서나 같은 사본을 쓰도록 직접 고른다.
  // 겹치지 않으면 cookies() 를 그대로 읽는다 — middleware 가 이 요청에서 갱신한 값은 거기에만 있다.
  const session = resolveSessionCookies(parseCookiePairs((await headers()).get('cookie')));
  // 로그인 쿠키는 호스트 전용으로만 쓴다(session-cookies.ts). 여기서는 `.picnic.fan` 사본을 만료시킬 수 없다 —
  // cookies() 는 이름마다 하나만 쓴다. 남은 사본은 다음 페이지 요청과 브라우저가 정리하고, 그때까지 모두 새 사본을 고른다.
  const write = (name: string, value: string, { domain: _domain, ...options }: CookieOptions) => {
    try {
      cookieStore.set({ name, value, ...options });
    } catch {
      // Server Component 에서는 쓸 수 없다
    }
  };

  return createServerClient<Database>(
    supabaseUrl,
    supabaseAnonKey,
    {
      cookies: {
        get(name: string) {
          if (session.stale && session.names.has(name)) return session.values.get(name);
          return cookieStore.get(name)?.value
        },
        set(name: string, value: string, options: CookieOptions) {
          write(name, value, options);
        },
        remove(name: string, options: CookieOptions) {
          // 검증값은 코드 교환만 지운다. 갱신에 실패한 API 요청이 진행 중인 로그인을 끊지 않게 한다.
          if (!isVerifierCookie(name)) write(name, '', options);
        },
      },
    }
  )
}

/**
 * 공개 클라이언트의 fetch. postgrest-js 가 재시도 요청에 붙이는 X-Retry-Count 헤더만 빼고 그대로 보낸다.
 *
 * Next 는 fetch 캐시 키에 요청 헤더를 넣는다. 헤더를 그대로 두면 재시도로 성공한 응답이 첫 시도와 다른 키에
 * 저장돼, 빌드에서 같은 조회를 하는 언어별 페이지가 응답을 나눠 쓰지 못하고 다시 조회한다.
 * 재시도 자체(네트워크 오류 1·2·4초 뒤, 503·520 의 Retry-After)는 postgrest-js 에 그대로 맡긴다.
 *
 * 전역 fetch 는 호출 시점에 읽는다 — Next 가 바꿔 끼운 fetch 를 거쳐야 캐시·잠금이 적용된다.
 */
export const fetchWithStableCacheKey: typeof fetch = (input, init) => {
  // 표준 fetch 처럼 init.headers 가 있으면 그것을, 없으면 Request 가 가진 헤더를 쓴다.
  // 빈 Headers 를 넘기면 Request 의 헤더(인증 포함)를 통째로 덮어쓴다.
  const source = init?.headers ?? (input instanceof Request ? input.headers : undefined);
  const headers = new Headers(source);
  headers.delete('x-retry-count');
  return fetch(input, { ...init, headers });
};

export function createPublicSupabaseServerClient(): SupabaseClient<Database> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

  if (!supabaseUrl) {
    throw new Error("SUPABASE_URL is not set in environment variables.");
  }
  if (!supabaseAnonKey) {
    throw new Error("SUPABASE_ANON_KEY is not set in environment variables.");
  }

  return createClient(
    supabaseUrl,
    supabaseAnonKey,
    { global: { fetch: fetchWithStableCacheKey } },
  );
}

// ------------------- 호환성을 위한 별칭 함수들 -------------------

/** @deprecated use createSupabaseServerClient instead */
export const createServerSupabaseClient = createSupabaseServerClient;

/** @deprecated use createSupabaseServerClient instead */
export const createServerSupabaseClientWithCookies = createSupabaseServerClient;

/** @deprecated use createSupabaseServerClient instead */
export const createPublicSupabaseClient = createPublicSupabaseServerClient;


export async function getServerUser() {
  const supabase = await createSupabaseServerClient();
  try {
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error) {
      if (!(error instanceof AuthSessionMissingError)) {
        logSafeError('auth.server.get_user.failed', error);
      }
      return null;
    }

    return user;
  } catch (error) {
    logSafeError('auth.server.get_user.failed', error);
    return null;
  }
}

/**
 * 탈퇴 회원 에러 클래스
 */
export class WithdrawnUserError extends Error {
  constructor(message = 'A member who has unsubscribed.') {
    super(message);
    this.name = 'WithdrawnUserError';
  }
}

/**
 * 사용자가 탈퇴 회원인지 확인
 * @param userId 확인할 사용자 ID
 * @returns 탈퇴 회원이면 true, 아니면 false
 */
/**
 * 탈퇴(soft delete) 여부. 기본은 조회 오류 시 false(fail-open) — 페이지 렌더 등 일반 경로를 깨지 않기 위해.
 * 결제·업로드·서명 URL 같은 민감 작업은 `failClosed: true` 로 조회 오류 시에도 차단한다.
 */
export async function isWithdrawnUser(
  userId: string,
  options: { failClosed?: boolean } = {},
): Promise<boolean> {
  const supabase = await createSupabaseServerClient();
  const { data: profile, error } = await supabase
    .from('user_profiles')
    .select('deleted_at')
    .eq('id', userId)
    .single();

  if (error) {
    // 프로필 행이 아직 없는 신규 가입자(PGRST116)는 탈퇴가 아니다 — 조회 실패와 구분한다
    if ((error as { code?: string }).code === 'PGRST116') return false;
    logSafeError('auth.server.withdrawal_check.failed', error, { errorCode: error.code });
    return options.failClosed === true;
  }

  return profile?.deleted_at != null;
}

export async function withAuth<T>(
  callback: (userId: string) => Promise<T>
): Promise<T> {
  const user = await getServerUser();
  if (!user) {
    throw new SupabaseAuthError('Authentication required.');
  }
  return callback(user.id);
}

/**
 * 인증 및 탈퇴 회원 체크를 포함한 래퍼 함수
 * 탈퇴 회원이면 WithdrawnUserError를 throw
 */
export async function withAuthAndWithdrawalCheck<T>(
  callback: (userId: string) => Promise<T>
): Promise<T> {
  const user = await getServerUser();
  if (!user) {
    throw new SupabaseAuthError('Authentication required.');
  }

  // 탈퇴 회원 체크
  const isWithdrawn = await isWithdrawnUser(user.id);
  if (isWithdrawn) {
    throw new WithdrawnUserError();
  }

  return callback(user.id);
}
