import { withSafeErrors } from '@/utils/with-safe-errors';
import { NextRequest, NextResponse } from 'next/server';
import { logSafeError, logSafeWarn } from '@/utils/log-safe-error';
import { isClientAuthError } from '@/utils/log-severity';
import { createServerClient } from '@supabase/ssr';
import { createSessionCookieStore } from '@/lib/supabase/session-cookies';
import { getSocialAuthService } from '@/lib/supabase/social/service';

// 모든 OAuth 제공자 동일 처리: 간단하고 일관된 Supabase 표준 OAuth

export const POST = withSafeErrors('auth.exchange_code.post.unhandled', async function POST(request: NextRequest) {
  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid request body', success: false }, { status: 400 });
    }
    const { code, provider, user, id_token, state } = body ?? {};

    if (!code) {
      return NextResponse.json(
        { error: 'OAuth 코드가 필요합니다', success: false },
        { status: 400 }
      );
    }

    // 서버사이드 Supabase 클라이언트 생성
    const sessionCookies = createSessionCookieStore(request.headers.get('cookie'), request.headers.get('host'), {
      hideSession: true,
      secure: request.nextUrl.protocol === 'https:',
    });
    const withCookies = (response: NextResponse) => {
      sessionCookies.applyTo(response, { path: '/', sameSite: 'lax' });
      return response;
    };

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { cookies: sessionCookies.cookies },
    );

    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    sessionCookies.keepVerifiers();

    if (error) {
      // SECURITY: never echo Supabase auth error details to clients —
      // they leak project metadata and internal state useful to attackers.
      // 만료·재사용 code 와 PKCE verifier 누락은 PKCE 흐름에서 일상적이다 (#75).
      (isClientAuthError(error) ? logSafeWarn : logSafeError)('auth.exchange_code.exchange.failed', error);
      return NextResponse.json(
        { error: 'OAuth 코드 교환 실패', success: false },
        { status: 400 }
      );
    }

    if (!data?.session) {
      return NextResponse.json(
        { error: '세션이 생성되지 않았습니다', success: false },
        { status: 400 }
      );
    }

    // 탈퇴 계정은 세션을 즉시 폐기한다(로그인 재진입 차단). 조회 오류는 차단 쪽으로 처리한다.
    const sessionUserId = data.user?.id ?? data.session.user?.id;
    if (sessionUserId) {
      const { data: profile, error: profileError } = await supabase
        .from('user_profiles')
        .select('deleted_at')
        .eq('id', sessionUserId)
        .maybeSingle();
      if (profileError || profile?.deleted_at) {
        if (profileError) logSafeError('auth.exchange_code.withdrawal.failed', profileError);
        try {
          await supabase.auth.signOut();
        } catch {
          // 세션 폐기 실패는 응답 코드로 대신 알린다
        }
        sessionCookies.clearSession(process.env.NEXT_PUBLIC_SUPABASE_URL!);
        return withCookies(NextResponse.json(
          { error: profileError ? 'withdrawal-check-failed' : 'withdrawn', success: false },
          { status: profileError ? 503 : 403 },
        ));
      }
    }

    // 로그인 직후: IP/국가 추적 함수 호출(비차단, 실패 무시)
    try {
      supabase
        .functions
        .invoke('track-country', { body: { source: 'login' } })
        .catch(() => {});
    } catch {
      // track-country 실패는 무시
    }

    // 🍎 Apple 특화 프로필 처리 (또는 다른 소셜 프로필 처리)
    if (provider && ['apple', 'google'].includes(provider)) {
      try {
        // SocialAuthService를 통한 프로필 처리
        const socialAuthService = getSocialAuthService(supabase);

        // Apple 특화 파라미터 준비
        const callbackParams: Record<string, string> = {};
        if (provider === 'apple') {
          if (user) callbackParams.user = user;
          if (id_token) callbackParams.id_token = id_token;
          if (state) callbackParams.state = state;
        }

        // 콜백 처리 (프로필 생성/업데이트)
        const callbackResult = await socialAuthService.handleCallback(
          provider as any,
          callbackParams
        );

        if (!callbackResult.success) {
          logSafeError('auth.exchange_code.profile.failed', callbackResult.error);
        }
      } catch (profileError) {
        logSafeError('auth.exchange_code.profile.failed', profileError);
        // 프로필 처리 실패해도 로그인 자체는 성공으로 처리
      }
    }

    return withCookies(NextResponse.json({
      success: true,
      message: 'OAuth 인증 성공',
      user: {
        id: data.user?.id,
        email: data.user?.email,
        provider: data.user?.app_metadata?.provider
      }
    }));

  } catch (error) {
    // SECURITY: stack traces and raw error messages must not reach API
    // responses, even in development — client-side telemetry can capture
    // them and forward to third parties.
    logSafeError('auth.exchange_code.failed', error);
    return NextResponse.json(
      { error: '서버 오류가 발생했습니다.', success: false },
      { status: 500 }
    );
  }
});
