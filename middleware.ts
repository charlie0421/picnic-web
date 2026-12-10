import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from "./config/settings";
import { createServerClient } from '@supabase/ssr';
import { AUTH_CALLBACK_PATH, STATIC_ASSET_PATH, decideLocaleRoute, resolvePreferredLanguage } from './lib/i18n/locale-routing';
import { chartHostPath } from './lib/charts/contract';
import { createSessionCookieStore, isCookieOf, parseCookiePairs, sessionKeyOf } from './lib/supabase/session-cookies';
import { localeOfPath } from './lib/required-agreement/contract';
import { readAgreementGate, type AgreementGate } from './lib/required-agreement/server';
import { claimsFailureGate, decidePageGate, isPageGatePath, pageGateResponse } from './lib/required-agreement/page-gate';

// 동의 상태 조회의 시간 제한. 느린 RPC 가 로그인한 모든 화면 요청(공개 화면 포함)을 붙잡지 않게 한다.
// 시간 안에 끝나지 않으면 조회 실패로 본다. 회원 화면만 막고 공개 화면은 통과한다(D3).
// readAgreementGate 의 기본 제한(5초) 대신 이 값을 넘겨 타이머가 하나만 돈다.
const AGREEMENT_GATE_TIMEOUT_MS = 2000;

function isLoginPath(pathname: string): boolean {
  // /login, /ko/login, /en/login 등
  return /^\/([a-z]{2}(-[a-z]{2})?\/)?login(\/|$)/i.test(pathname);
}

/** 리다이렉트 언어. 경로의 언어, 없으면 locale 쿠키, 그것도 지원하지 않으면 기본 언어. */
function redirectLanguage(pathLang: string | null, cookieLocale: string | undefined): string {
  const lang = pathLang || cookieLocale || DEFAULT_LANGUAGE;
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(lang) ? lang : DEFAULT_LANGUAGE;
}

// 예전에 middleware 가 만들던 경로 기반 요청 헤더. 지금은 읽는 곳이 없고 만들지도 않는다
// (<html lang> 은 [lang] 파라미터로 정한다. 서버 컴포넌트가 요청 헤더를 읽으면 그 페이지는 동적 렌더링이 된다).
// 예전 코드나 서드파티가 클라이언트가 보낸 값을 신뢰하지 않도록 인바운드 값은 계속 지운다.
const ROUTING_REQUEST_HEADERS = ['x-locale', 'x-pathname', 'x-url'] as const;

function buildForwardedRequestHeaders(req: NextRequest): Headers {
  const headers = new Headers(req.headers);
  for (const name of ROUTING_REQUEST_HEADERS) {
    headers.delete(name);
  }
  return headers;
}

export async function middleware(req: NextRequest) {
  const host = req.headers.get('host');
  if (host?.toLowerCase() === 'chart.picnic.fan') {
    const path = req.nextUrl.pathname;
    const preferred = resolvePreferredLanguage({
      referer: req.headers.get('referer'), host, cookieLocale: req.cookies.get('locale')?.value ?? null,
      acceptLanguage: req.headers.get('accept-language'),
    });
    const chartPath = chartHostPath(host, path, preferred);
    if (chartPath || /^\/charts(?:\/(?:business|artists))?\/?$/.test(path)) {
      const target = new URL('https://chart.picnic.fan');
      target.pathname = chartPath ?? `/${preferred}${path}`;
      target.search = req.nextUrl.search;
      const res = NextResponse.redirect(target, 307);
      res.headers.set('Cache-Control', 'private, no-store');
      return res;
    }
    const chartRoute = /^\/([^/]+)\/charts(?:\/(?:business|artists))?\/?$/.exec(path);
    if (chartRoute && (SUPPORTED_LANGUAGES as readonly string[]).includes(chartRoute[1])) {
      return NextResponse.next({ request: { headers: buildForwardedRequestHeaders(req) } });
    }
    if (!STATIC_ASSET_PATH.test(path) && !path.startsWith('/api/') && !path.startsWith('/_next/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new NextResponse(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
      }
      const target = new URL('https://www.picnic.fan');
      target.pathname = path;
      target.search = req.nextUrl.search;
      return NextResponse.redirect(target, 307);
    }
  }
  // 언어 접두어 판정을 맨 앞에 둔다(인앱 안내·Supabase·getClaims 보다 먼저).
  // 리다이렉트는 Supabase 가 쿠키를 쓰기 전에 나가므로 옮길 쿠키가 없고, 세션 갱신과 탈퇴 차단은
  // 목적지 요청에서 middleware 가 다시 돌 때 적용된다. 규칙은 lib/i18n/locale-routing.ts 에 있다.
  const decision = decideLocaleRoute(req.nextUrl.pathname, {
    referer: req.headers.get('referer'),
    host: req.headers.get('host'),
    cookieLocale: req.cookies.get('locale')?.value ?? null,
    acceptLanguage: req.headers.get('accept-language'),
  });
  if (decision.type === 'redirect') {
    const url = req.nextUrl.clone();
    url.pathname = decision.pathname; // 쿼리는 그대로 남는다
    // 307: 메서드와 본문을 유지한다. 영구 리다이렉트를 쓰지 않아 롤백이 깨끗하다.
    const redirect = NextResponse.redirect(url, 307);
    redirect.headers.set('Cache-Control', 'private, no-store');
    return redirect;
  }

  // 로그인 쿠키. 같은 이름의 사본이 두 벌 와도 하나를 고르고, 쓸 때는 호스트 전용으로 쓴다(lib/supabase/session-cookies.ts).
  // 갱신에 실패해도 세션과 검증값을 지우지 않는다: 늦게 도착한 응답이 다른 탭의 로그인을 지우지 않게 한다.
  const sessionCookies = createSessionCookieStore(req.headers.get('cookie'), req.headers.get('host'), {
    background: true,
    secure: req.nextUrl.protocol === 'https:',
  });
  const forwardedHeaders = buildForwardedRequestHeaders(req);
  const forwardedCookie = sessionCookies.requestHeader();
  if (forwardedCookie !== null) forwardedHeaders.set('cookie', forwardedCookie);

  // Create a response that we can modify cookies on
  const res = NextResponse.next({
    request: { headers: forwardedHeaders },
  });

  // 인앱 브라우저 (KakaoTalk, Twitter/X, Facebook, Instagram, Line, NAVER) hard redirect.
  // 인앱은 DOM mutation, OAuth third-party cookie 차단, 결제 redirect 제약 등으로
  // 핵심 기능이 자주 깨진다. /open-in-browser interstitial 로 외부 브라우저 유도.
  try {
    const ua = req.headers.get('user-agent') || '';
    const url = new URL(req.url);
    const pathname = url.pathname;

    // SNS 미리보기/검색엔진 봇은 redirect 하지 않는다 (OGP, 인덱싱 영향).
    const isBot = /bot|crawler|spider|googlebot|bingbot|duckduckbot|yandexbot|baiduspider|facebookexternalhit|twitterbot|linkedinbot|slackbot|whatsapp|telegrambot|discordbot|kakaobot|naverbot|yeti/i.test(ua);

    // 인앱 브라우저 식별. UA 패턴은 각 앱 공식 문서/실측 기준.
    // - KakaoTalk: "KAKAOTALK"
    // - Facebook: "FBAV", "FBAN", "FB_IAB" (in-app browser)
    // - Instagram: "Instagram"
    // - Twitter/X: "Twitter for iPhone/iPad", "TwitterAndroid", "Twitter Lite"
    // - Line: "Line/"
    // - NAVER: "NAVER(inapp" (네이버 앱)
    const isInApp = !isBot && /KAKAOTALK|FBAV|FBAN|FB_IAB|Instagram|Twitter for|TwitterAndroid|Twitter Lite|Line\/|NAVER\(inapp/i.test(ua);

    const isAlreadyOpenPage = /\/open-in-browser(\/|$)/.test(pathname);
    const isApi = pathname.startsWith('/api/');
    const isStatic = STATIC_ASSET_PATH.test(pathname);
    // OAuth callback 은 인앱에서도 통과시켜야 callback handler 가 동작
    const isAuthCallback = pathname.startsWith('/auth/callback');

    if (isInApp && !isAlreadyOpenPage && !isApi && !isStatic && !isAuthCallback) {
      const returnTo = `${pathname}${url.search}` || '/';
      const target = new URL(`/open-in-browser`, url.origin);
      target.searchParams.set('returnTo', returnTo);
      return NextResponse.redirect(target);
    }
  } catch (_) {}

  // 로그인 코드를 들고 온 OAuth 콜백(/auth/callback, /auth/callback/<provider>)에서는 기존 세션을 건드리지 않는다.
  // 콜백 페이지는 코드를 /api/auth/callback 으로 넘기기만 하고, 그 라우트가 새 세션을 쓰고 탈퇴 계정을 막는다.
  // 여기서 갱신하면 곧 바뀔 세션의 결과가 새 로그인과 엇갈린다. 코드가 없는 콜백(취소 등)은 보통 요청으로 다룬다.
  if (AUTH_CALLBACK_PATH.test(req.nextUrl.pathname) && req.nextUrl.searchParams.has('code')) {
    return res;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return res;
  }

  // 이 클라이언트가 쓴 쿠키는 sessionCookies 에 모였다가, 돌려줄 응답이 정해진 뒤 한 번에 실린다.
  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, { cookies: sessionCookies.cookies });

  // 동의 판정을 응답으로 바꾼다. 통과면 null. 이 요청에서 갱신한 세션 쿠키를 잃지 않게 싣는다.
  const gateResponse = (gate: AgreementGate) => {
    const gateDecision = decidePageGate({
      gate,
      method: req.method,
      pathname: req.nextUrl.pathname,
      search: req.nextUrl.search,
      lang: redirectLanguage(localeOfPath(req.nextUrl.pathname) ?? decision.lang, req.cookies.get('locale')?.value),
    });
    const gateRes = pageGateResponse(gateDecision, req.url);
    if (gateRes) sessionCookies.applyTo(gateRes);
    return gateRes;
  };

  // 세션 갱신·검증은 getClaims 로 한다 — 만료 access token 은 refresh 하고(쿠키 갱신),
  // 비대칭 서명 키(ES256 JWKS)면 Auth 서버 왕복 없이 로컬에서 JWT 를 검증한다(HS 토큰은 SDK 가 getUser 로 폴백).
  // 매 요청 getUser() 호출을 없애되, 탈퇴 계정 방어 계층은 로그인 요청에 한해 유지한다(비로그인은 네트워크 0).
  try {
    // 예외도 판정에 쓴다. 세션 쿠키가 있으면 조회 실패, 없으면 예전처럼 통과다.
    let claimsData: { claims?: { sub?: unknown } } | null = null;
    let claimsError: unknown = null;
    let claimsThrown = false;
    try {
      ({ data: claimsData, error: claimsError } = await supabase.auth.getClaims());
    } catch (e) {
      claimsError = e;
      claimsThrown = true;
    }
    const userId = typeof claimsData?.claims?.sub === 'string' ? claimsData.claims.sub : null;

    // 세션 쿠키가 있는데 사용자를 확인하지 못했다. 통과시키면 회원 화면이 서버에서 다시 사용자를 읽어
    // 동의 확인 없이 그린다. 세션 없음·무효가 확실할 때만 지금처럼 통과하고, 그 밖은 조회 실패다(D3).
    if (!userId) {
      const sessionKey = sessionKeyOf(supabaseUrl);
      const fallbackGate = claimsFailureGate({
        error: claimsError,
        thrown: claimsThrown,
        hasSessionCookie: parseCookiePairs(req.headers.get('cookie')).some((pair) => isCookieOf(pair.name, sessionKey)),
        pathname: req.nextUrl.pathname,
      });
      const fallbackRes = fallbackGate ? gateResponse(fallbackGate) : null;
      if (fallbackRes) return fallbackRes;
    }

    // 탈퇴(soft delete) 계정 방어계층 — 세션을 끊고, 로그인 페이지가 아니면 로그인으로 보낸다
    if (userId) {
      const url = new URL(req.url);
      const pathname = url.pathname;

      // 필수 약관 동의 상태(PICNIC-3353)를 탈퇴 조회와 함께 보낸다. 면제 경로와 화면이 아닌 경로는 부르지 않는다.
      // 상태는 이 요청의 세션 클라이언트로 읽는다(RPC EXECUTE 는 authenticated 에만 있다).
      const gateRead: Promise<AgreementGate | null> = isPageGatePath(req.nextUrl.pathname)
        ? readAgreementGate(supabase, userId, { timeoutMs: AGREEMENT_GATE_TIMEOUT_MS }).catch((): AgreementGate => 'unavailable')
        : Promise.resolve(null);
      const profileRead = (async () => {
        const { data: profile } = await supabase
          .from('user_profiles')
          .select('deleted_at')
          .eq('id', userId)
          .maybeSingle();
        return profile;
      })().then(
        (profile) => ({ ok: true as const, profile }),
        () => ({ ok: false as const }),
      );
      const [profileResult, gate] = await Promise.all([profileRead, gateRead]);

      // 탈퇴 판정이 먼저다. 탈퇴 계정은 동의 판정을 하지 않는다.
      let withdrawn = false;
      try {
        if (!profileResult.ok) throw new Error('profile lookup failed');
        const { profile } = profileResult;

        if (profile?.deleted_at) {
          withdrawn = true;
          // 세션 즉시 종료
          try {
            await supabase.auth.signOut();
          } catch (_) {}
          sessionCookies.clearSession(supabaseUrl);

          // 로그인 페이지에서는 세션만 끊고 보낸다(리다이렉트하면 돌고 돈다). 코드 교환에 실패했거나
          // 공급자에서 취소하고 돌아온 탈퇴 계정이 여기로 온다.
          if (!isLoginPath(pathname)) {
            const redirectLang = redirectLanguage(decision.lang, req.cookies.get('locale')?.value);

            const redirectUrl = new URL(`/${redirectLang}/login`, url.origin);
            redirectUrl.searchParams.set('error', 'withdrawn');

            const blockRes = NextResponse.redirect(redirectUrl);
            sessionCookies.applyTo(blockRes);
            return blockRes;
          }
        }
      } catch (_) {
        // 조회 실패 시 fail-open (기존 플로우 유지 — 콜백/프로필 API에서 2차 차단됨)
      }

      if (!withdrawn && gate !== null) {
        const gateRes = gateResponse(gate);
        if (gateRes) return gateRes;
      }
    }
  } catch (_) {
    // Ignore auth errors in middleware
  }

  sessionCookies.applyTo(res);
  return res;
}

export const config = {
  // 정적 공개 파일은 middleware 대상에서 제외한다(퍼블릭 우선 서빙).
  // - 루트의 파일은 정확한 이름으로 적는다(끝의 `$`). 이름의 앞부분만 보면 /api, /favicon.ico/vote,
  //   /sitemap-foo.xml 같은 없는 경로가 middleware 를 건너뛰어 [lang] 으로 샌다.
  // - sitemap-N.xml 은 next-sitemap 이 만드는 0–99 만 제외한다.
  // - public/ 자산 디렉터리(/images, /locales, /favicon, /concert2025/image·video)와 /api/ 는 통째로 제외한다.
  //   그 아래의 없는 경로는 app/<디렉터리>/[...slug]/route.ts 가 404 로 받는다.
  // - 확장자로 제외하지 않는다 — /ko/vote/295.json 처럼 확장자가 붙은 [lang] 경로도 페이지다.
  // - matcher 는 정적 분석 대상이라 상수를 참조할 수 없다. lib/i18n/locale-routing.ts 의 STATIC_ASSET_PATH 와
  //   같은 기준을 유지한다(동기화는 __tests__/middleware/pass-through-sync.test.ts).
  matcher: [
    "/((?!api/|_next/static|_next/image|favicon\\.ico$|apple-touch-icon(?:-precomposed)?\\.png$|robots\\.txt$|app-ads\\.txt$|ads\\.txt$|sitemap\\.xml$|sitemap-(?:0|[1-9]\\d?)\\.xml$|(?:en|ko|zh-cn|zh-tw|ja|id|es|bn|tl|th|vi|my)/sitemap\\.xml$|manifest\\.json$|site\\.webmanifest$|apple-developer-domain-association\\.txt$|images/|locales/|favicon/|concert2025/(?:image|video)/|firebase-messaging-sw\\.js$|emergency-auth-fix\\.js$|portone-return\\.html$|portone-return\\.js$).*)",
  ],
};
