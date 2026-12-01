import { withSafeErrors } from '@/utils/with-safe-errors';
import { NextResponse } from 'next/server';
import { logSafeError, logSafeWarn } from '@/utils/log-safe-error';
import { isClientAuthError } from '@/utils/log-severity';
import { createServerClient } from '@supabase/ssr';
import type { AuthError } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { createSessionCookieStore, sharedCookieDomain } from '@/lib/supabase/session-cookies';
import { SUPPORTED_LANGUAGES, DEFAULT_LANGUAGE } from '@/config/settings';
import { loginErrorPath, providerErrorReason } from '@/utils/login-error';

function resolveCanonicalOrigin(requestUrl: URL): string {
  const configuredSiteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configuredSiteUrl) {
    try {
      const parsed = new URL(configuredSiteUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fall back to the current behavior when the optional env is malformed.
    }
  }
  return requestUrl.origin;
}

/** 실제로 이동할 주소로 풀어 본 뒤 같은 출처인지 본다. `/\\호스트` 처럼 다른 출처로 풀리는 경로를 막는다. */
function resolveInternalRedirect(path: string, origin: string): URL {
  try {
    const url = new URL(path, origin);
    if (path.startsWith('/') && !path.startsWith('//') && url.origin === origin) return url;
  } catch {
    // 풀 수 없는 주소
  }
  return new URL('/', origin);
}

/**
 * 로그인을 마칠 출처. 로그인 쿠키는 호스트 전용이므로, 콜백이 우리 도메인에서 돌면 **그 호스트**로 돌아가야 세션이 보인다.
 * 그 밖의 호스트(위조된 Host, *.vercel.app)와 로컬 설정은 설정된 출처로 보낸다.
 */
function resolveLoginOrigin(host: string | null, canonical: URL): string {
  return host && sharedCookieDomain(host) && sharedCookieDomain(canonical.host) ? new URL(`${canonical.protocol}//${host}`).origin : canonical.origin;
}

function extractLangFromPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const match = path.match(/^\/([a-z]{2}(-[a-z]{2})?)(?=\/|$)/i);
  if (!match) return null;
  const candidate = match[1].toLowerCase();
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(candidate)
    ? candidate
    : null;
}

/** 로그인 페이지와 실패 화면은 /[lang]/login 아래에 있다. 복귀 경로, locale 쿠키, 기본 언어 순으로 고른다. */
function loginLanguage(
  cookieStore: { get(name: string): { value: string } | undefined },
  ...paths: string[]
): string {
  const saved = cookieStore.get('locale')?.value;
  return (
    paths.map(extractLangFromPath).find(Boolean) ||
    (saved && (SUPPORTED_LANGUAGES as readonly string[]).includes(saved) ? saved : null) ||
    DEFAULT_LANGUAGE
  );
}

export const GET = withSafeErrors('auth.callback.get.unhandled', async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const { searchParams } = requestUrl;
  const requestHeaders = await headers();
  const canonicalOrigin = resolveLoginOrigin(requestHeaders.get('host'), new URL(resolveCanonicalOrigin(requestUrl)));
  const canonicalUrl = new URL(canonicalOrigin);
  const code = searchParams.get('code');
  // 만약 소셜 로그인 제공자로부터 'next' 파라미터를 받는다면,
  // 로그인 후 해당 경로로 리디렉션할 수 있습니다.
  const rawNext = searchParams.get('next') ?? '/';
  const nextUrl = resolveInternalRedirect(rawNext, canonicalOrigin);

  if (code) {
    const cookieStore = await cookies();
    const host = canonicalUrl.hostname;
    const isLocal =
      host.includes('localhost') ||
      host.startsWith('127.') ||
      host.endsWith('.local');
    const secure = canonicalUrl.protocol === 'https:' && !isLocal;
    const cookieDefaults = { path: '/', sameSite: 'lax' as const, ...(secure ? { secure: true } : {}) };

    // Always redirect to the configured canonical origin when available.
    const redirectResponse = NextResponse.redirect(nextUrl);

    // 로그인 쿠키는 호스트 전용으로 쓰고 예전 `.picnic.fan` 사본을 만료시킨다(lib/supabase/session-cookies.ts).
    const sessionCookies = createSessionCookieStore(requestHeaders.get('cookie'), host, { hideSession: true });
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { cookies: sessionCookies.cookies },
    );

    // auth-js 는 AuthError 만 돌려주고 나머지는 던진다(예: 읽을 수 없는 응답). 던진 것도 같은 실패로 다룬다.
    const { data: exchangeData, error } = await supabase.auth
      .exchangeCodeForSession(code)
      .catch((thrown: AuthError) => ({ data: null, error: thrown }));
    sessionCookies.keepVerifiers();
    if (!error) {
      // 탈퇴(soft delete) 처리된 계정은 로그인 차단
      // 신규 가입의 경우 user_profiles row가 아직 생성되지 않았을 수 있으며,
      // 이때는 maybeSingle() → null 이 반환되어 profile?.deleted_at === undefined 로 평가되므로
      // 차단되지 않고 정상 가입 플로우로 진행된다 (기대 동작).
      const userId = exchangeData?.user?.id;
      if (userId) {
        try {
          const { data: profile, error: profileError } = await supabase
            .from('user_profiles')
            .select('deleted_at')
            .eq('id', userId)
            .maybeSingle();

          const lang = loginLanguage(cookieStore, nextUrl.pathname);

          if (profileError) {
            logSafeError('auth.callback.withdrawal.failed', profileError);

            // 확인하지 못한 이번 로그인만 버린다. 이 브라우저와 다른 기기에 있던 세션은 그대로 둔다(쿠키를 쓰지 않는다).
            try {
              await supabase.auth.signOut({ scope: 'local' });
            } catch (signOutError) {
              logSafeError('auth.callback.signout.failed', signOutError);
            }
            return NextResponse.redirect(new URL(loginErrorPath('check_failed', lang), canonicalOrigin));
          }

          if (profile?.deleted_at) {
            // 세션 즉시 종료 (쿠키 삭제까지 포함)
            try {
              await supabase.auth.signOut();
            } catch (signOutError) {
              logSafeError('auth.callback.signout.failed', signOutError);
            }

            const withdrawnResponse = NextResponse.redirect(new URL(`/${lang}/login?error=withdrawn`, canonicalOrigin));

            // signOut 이 실패했어도 이 로그인의 세션 쿠키는 남기지 않는다
            sessionCookies.clearSession(process.env.NEXT_PUBLIC_SUPABASE_URL!);
            sessionCookies.applyTo(withdrawnResponse, cookieDefaults);

            return withdrawnResponse;
          }
        } catch (withdrawalCheckError) {
          logSafeError('auth.callback.withdrawal.failed', withdrawalCheckError);
          // 안전 측면에서 확인 실패 시에는 로그인 진행 (기존 동작 유지)
        }
      }

      // verify 호출 없이 바로 리디렉션
      sessionCookies.applyTo(redirectResponse, cookieDefaults);
      return redirectResponse;
    }

    // 만료·재사용 code 와 검증값 누락은 일상적이므로 WARN 이다(exchange-code 와 같은 기준).
    (isClientAuthError(error) ? logSafeWarn : logSafeError)('auth.callback.exchange.failed', error);
  }

  // 실패 화면이 안내한다. 오류 내용은 주소에 싣지 않는다. 코드가 없으면 제공자가 돌려준 오류로 취소를 가려낸다.
  const reason = code ? 'exchange_failed' : providerErrorReason({ error: searchParams.get('error'), error_code: searchParams.get('error_code') });
  return NextResponse.redirect(new URL(loginErrorPath(reason, loginLanguage(await cookies(), nextUrl.pathname)), canonicalOrigin));
});
