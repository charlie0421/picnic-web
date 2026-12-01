if (process.env.NEXT_PUBLIC_REPLAY_LOCAL_TEST === '1' && (process.env.VERCEL || process.env.VERCEL_ENV)) {
  throw new Error('Replay local harness must not be deployed to Vercel');
}

// sentry 설정 래퍼 추가
require('./scripts/replay-diagnostic/test-build.cjs').validateDiagnosticTestBuild(process.env);
const { withSentryConfig } = require('@sentry/nextjs');
const { nextConfigOverrides } = require('./scripts/envelope-test/build-switch');
const { getDiagnosticBuildMetadata } = require('./scripts/replay-diagnostic/build-metadata.cjs');
let diagnosticMetadata = { commit: '', manifestSha256: '', release: '', environment: '' };
try {
  diagnosticMetadata = getDiagnosticBuildMetadata({ env: process.env, root: __dirname });
} catch {
  // Missing deployment metadata disables diagnostics; the build wrapper enforces strict activation.
  console.warn('Replay diagnostic disabled: build metadata unavailable');
}

// 환경 변수로 Sentry 경고 억제
process.env.SENTRY_SUPPRESS_INSTRUMENTATION_FILE_WARNING = '1';

// 빌드 버전 생성 (빌드 시에만)
let buildVersion = process.env.BUILD_VERSION;
if (!buildVersion && process.env.NODE_ENV === 'production') {
  try {
    const { generateBuildVersion } = require('./scripts/generate-build-version');
    buildVersion = generateBuildVersion();
  } catch (e) {
    console.warn('⚠️ 빌드 버전 생성 실패, 기본값 사용');
    buildVersion = `${new Date().toISOString().split('T')[0]}.0000.001`;
  }
}

// 빌드 시간 생성 (중복 정의 방지를 위해 변수로 분리)
const buildTime = new Date().toISOString();

// Sentry 릴리스·소스맵 업로드는 scripts/sentry-build-options.js 가 정한다 — Vercel 빌드에서만
// 켜지고, 릴리스는 한 빌드에 하나(picnic-web@<BUILD_VERSION>)다.
const { sentryBuildOptions } = require('./scripts/sentry-build-options');
const sentryBuild = sentryBuildOptions({ buildVersion, env: process.env });
const sentryPluginEnabled = sentryBuild.enabled;

/** @type {import('next').NextConfig} */
const nextConfig = {
  // envelope 테스트 전용 빌드(ENVELOPE_TEST=1)에서만 산출물을 별도 디렉터리(.next-envtest)에 둔다.
  // 보통 빌드에서는 빈 객체다. Vercel 빌드에서 켜면 throw 한다.
  ...nextConfigOverrides(process.env),

  reactStrictMode: true,
  outputFileTracingIncludes: {
    '/api/replay/eligibility': ['./lib/sentry/replay/generated/diagnostic-proof.json', process.env.ENVELOPE_TEST === '1' ? './.next-envtest/BUILD_ID' : './.next/BUILD_ID'],
  },


  // Sentry 가 client-side 에러를 decode 할 수 있도록 browser sourcemap 생성.
  // Sentry plugin 의 hideSourceMaps:true 가 업로드 후 .map 파일을 삭제하므로
  // public 노출은 없음 (`Yd` 같은 식별 불가 minified 에러를 풀기 위함).
  productionBrowserSourceMaps: true,
  
  // 환경변수 명시적 설정 (브라우저에서 사용 가능하도록)
  env: {
    NEXT_PUBLIC_REPLAY_DIAGNOSTIC_TEST: process.env.NEXT_PUBLIC_REPLAY_DIAGNOSTIC_TEST === '1' ? '1' : '',
    NEXT_PUBLIC_REPLAY_DIAGNOSTIC_COMMIT: diagnosticMetadata.commit,
    NEXT_PUBLIC_REPLAY_DIAGNOSTIC_MANIFEST_SHA256: diagnosticMetadata.manifestSha256,
    NEXT_PUBLIC_REPLAY_DIAGNOSTIC_RELEASE: diagnosticMetadata.release,
    NEXT_PUBLIC_REPLAY_DIAGNOSTIC_ENVIRONMENT: diagnosticMetadata.environment,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_BUILD_VERSION: buildVersion,
    NEXT_PUBLIC_BUILD_TIME: buildTime,
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
    // Inline the empty default so normal builds remove the local bridge and Worker import.
    NEXT_PUBLIC_REPLAY_LOCAL_TEST: process.env.NEXT_PUBLIC_REPLAY_LOCAL_TEST === '1' ? '1' : '',
    // 서버·엣지(SENTRY_RELEASE)와 클라이언트(NEXT_PUBLIC_*)가 같은 릴리스 이름을 인라인으로 받는다
    SENTRY_RELEASE: sentryBuild.release.name,
    NEXT_PUBLIC_SENTRY_RELEASE: sentryBuild.release.name,
    // 비활성 분기는 undefined 가 아니라 빈 문자열: Next 는 config.env 의
    // null/undefined 항목을 건너뛰어(lib/static-env.js getNextConfigEnv) 셸이나
    // Vercel 에 잔존하는 raw NEXT_PUBLIC_SENTRY_APPLICATION_KEY 가 그대로
    // 인라인된다. 빈 문자열은 raw 값을 덮는다.
    NEXT_PUBLIC_SENTRY_APPLICATION_KEY: sentryPluginEnabled ? sentryBuild.applicationKey : '',
  },
  
  // 페이지 및 레이아웃 최적화 설정
  compiler: {
    // 불필요한 JavaScript 제거 
    removeConsole: process.env.NODE_ENV === 'production' ? {
      exclude: ['error', 'warn'],
    } : false,
  },
  
  // 서버 컴포넌트가 자주 변경되지 않는 경우 정적 페이지 생성 시간 최적화
  staticPageGenerationTimeout: 120, // 2분으로 타임아웃 설정
  
  // 이미지 최적화
  images: {
    // 배포 환경에서는 이미지 최적화 활성화 (unoptimized: false)
    unoptimized: process.env.NODE_ENV !== 'production',
    formats: ['image/avif', 'image/webp'],
    remotePatterns: [
      { protocol: 'https', hostname: 'xtijtefcycoeqludlngc.supabase.co' },
      { protocol: 'https', hostname: 'api.picnic.fan' },
      { protocol: 'https', hostname: 'cdn.picnic.fan' },
      { protocol: 'https', hostname: 'picnic-fan.s3.ap-northeast-2.amazonaws.com' },
      { protocol: 'https', hostname: 'img.youtube.com' }
    ],
    // 로컬 이미지에 쿼리 스트링 허용 (Next.js 15+)
    localPatterns: [
      { pathname: '/**' },
    ],
    minimumCacheTTL: 3600, // 이미지 캐시 시간 설정 (1시간, 초 단위)
  },
  
  // 실험적 기능 활성화
  experimental: {
    // 프리렌더 재시도(기본 1회 = 재시도 없음). ISR 페이지(rewards·faq·notice·download)의 조회는 실패를 폴백으로
    // 바꾸지 않고 예외로 전파하므로, 빌드 중 Supabase 조회가 일시 실패하면 그 페이지의 프리렌더가 실패한다.
    // 지수 백오프(0.5~2초)로 최대 3번까지 다시 시도해 일시 오류로 배포가 실패하지 않게 한다.
    staticGenerationRetryCount: 3,
    // 서버 컴포넌트에서 React 18 스트리밍 활성화
    serverActions: {
      enabled: true,
      // 첨부파일 업로드를 위한 서버 액션 본문 크기 제한 상향 (기본 1MB)
      bodySizeLimit: '26mb'
    },
    // CSS 최적화 비활성화 (빌드 속도 개선 - critters가 느림)
    optimizeCss: false,
    // 프리페치 최적화 활성화
    optimisticClientCache: true,
    // 스크롤 복원 개선
    scrollRestoration: true,
    // date-fns 등 대형 유틸 패키지의 개별 모듈 import 강제
    optimizePackageImports: ['date-fns', 'date-fns-tz', 'react-toastify', 'lucide-react', '@heroicons/react'],
  },

  async headers() {
    // SECURITY: `Access-Control-Allow-Origin: *` combined with
    // `Access-Control-Allow-Credentials: true` is rejected by browsers per
    // the CORS spec (the spec disallows wildcard + credentials), so the
    // combo never worked for credentialed requests anyway. Routes that
    // need credentialed cross-origin support (e.g. /api/auth/logout)
    // already echo a specific Origin from a route-local allowlist. Here
    // we keep wildcard for non-credentialed reads (proxy compatibility)
    // and drop the misleading credentials flag.
    return [
      {
        source: '/api/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,OPTIONS,PATCH,DELETE,POST,PUT' },
          { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, apikey, Authorization' },
        ]
      },
      {
        source: '/supabase-proxy/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,OPTIONS,PATCH,DELETE,POST,PUT' },
          { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, apikey' },
        ]
      },
      {
        source: '/:lang/supabase-proxy/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,OPTIONS,PATCH,DELETE,POST,PUT' },
          { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, apikey' },
        ]
      },
      // 추가 캐싱 헤더 설정
      {
        source: '/images/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }
        ]
      },
      {
        source: '/_next/static/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }
        ]
      },
    ];
  },
  
  async redirects() {
    return [
      // chart.picnic.fan 의 첫 화면과 언어 주소. 아래의 투표 목록 규칙보다 먼저 와야 한다. 나머지 경로는 middleware 가 보낸다.
      {
        source: '/',
        has: [{ type: 'host', value: 'chart\\.picnic\\.fan' }],
        destination: 'https://www.picnic.fan/charts',
        permanent: false
      },
      {
        source: '/:lang(en|ko|zh-cn|zh-tw|ja|id|es|bn|tl|th|vi|my)',
        has: [{ type: 'host', value: 'chart\\.picnic\\.fan' }],
        destination: 'https://www.picnic.fan/:lang/charts',
        permanent: false
      },
      // 진입 경로를 페이지 함수 없이 최종 투표 목록으로 바로 보낸다.
      { source: '/', destination: '/en/vote', permanent: false },
      {
        source: '/:lang(en|ko|zh-cn|zh-tw|ja|id|es|bn|tl|th|vi|my)',
        destination: '/:lang/vote',
        permanent: false
      },
      // 언어 접두어 없는 /vote, /vote/:id, /mypage, /concert2025 는 여기서 리다이렉트하지 않는다.
      // 설정 리다이렉트는 middleware 보다 먼저 실행돼, 인앱 브라우저 안내와 탈퇴 계정 리다이렉트의 언어가
      // en 으로 고정된다. 그 경로들은 app/(bare)/ 의 페이지가 리다이렉트한다(middleware 가 먼저 본다).
      // download.html을 download로 리디렉션 (middleware가 언어 처리)
      {
        source: '/download.html',
        destination: '/download',
        permanent: false
      },
      // 언어가 포함된 download.html도 처리
      {
        source: '/:lang/download.html',
        destination: '/:lang/download',
        permanent: false
      },
      // Play 스토어에 등록된 옛 개인정보처리방침 주소
      { source: '/privacy_en.html', destination: '/en/privacy', permanent: false },
      { source: '/privacy_ko.html', destination: '/ko/privacy', permanent: false },
      // PR #107 전의 리다이렉트 버그가 만든 주소(/download → /download/vote, /login?error=x → /login/vote).
      // 저장된 주소로 들어오는 요청을 원래 페이지로 되돌린다. 접두어 없는 쪽의 언어는 middleware 가 붙인다.
      { source: '/download/vote', destination: '/download', permanent: false },
      { source: '/login/vote', destination: '/login', permanent: false },
      {
        source: '/:lang(en|ko|zh-cn|zh-tw|ja|id|es|bn|tl|th|vi|my)/download/vote',
        destination: '/:lang/download',
        permanent: false
      },
      {
        source: '/:lang(en|ko|zh-cn|zh-tw|ja|id|es|bn|tl|th|vi|my)/login/vote',
        destination: '/:lang/login',
        permanent: false
      },
      // VOTE 단독 서비스화 — 비-VOTE 서비스 진입 URL 은 VOTE 홈으로 (롤백: 이 블록 삭제)
      { source: '/goong-hap/:path*',        destination: '/vote',        permanent: false },
      { source: '/:lang/goong-hap/:path*',  destination: '/:lang/vote',  permanent: false },
      { source: '/community/:path*',        destination: '/vote',        permanent: false },
      { source: '/:lang/community/:path*',  destination: '/:lang/vote',  permanent: false },
      { source: '/pic/:path*',              destination: '/vote',        permanent: false },
      { source: '/:lang/pic/:path*',        destination: '/:lang/vote',  permanent: false },
      { source: '/novel/:path*',            destination: '/vote',        permanent: false },
      { source: '/:lang/novel/:path*',      destination: '/:lang/vote',  permanent: false },
      { source: '/goong-hap',               destination: '/vote',        permanent: false },
      { source: '/:lang/goong-hap',         destination: '/:lang/vote',  permanent: false },
      { source: '/community',               destination: '/vote',        permanent: false },
      { source: '/:lang/community',         destination: '/:lang/vote',  permanent: false },
      { source: '/pic',                     destination: '/vote',        permanent: false },
      { source: '/:lang/pic',               destination: '/:lang/vote',  permanent: false },
      { source: '/novel',                   destination: '/vote',        permanent: false },
      { source: '/:lang/novel',             destination: '/:lang/vote',  permanent: false },
      // 커뮤니티 데이터 의존 마이페이지 하위 메뉴
      { source: '/mypage/posts/:path*',       destination: '/mypage',       permanent: false },
      { source: '/:lang/mypage/posts/:path*', destination: '/:lang/mypage', permanent: false },
      { source: '/mypage/posts',              destination: '/mypage',       permanent: false },
      { source: '/:lang/mypage/posts',        destination: '/:lang/mypage', permanent: false },
      { source: '/mypage/comments/:path*',       destination: '/mypage',       permanent: false },
      { source: '/:lang/mypage/comments/:path*', destination: '/:lang/mypage', permanent: false },
      { source: '/mypage/comments',              destination: '/mypage',       permanent: false },
      { source: '/:lang/mypage/comments',        destination: '/:lang/mypage', permanent: false }
    ];
  },
  
  async rewrites() {
    return [
      {
        source: '/supabase-proxy/:path*',
        destination: 'https://xtijtefcycoeqludlngc.supabase.co/:path*'
      },
      {
        // :lang 을 정규 언어로 제한한다. 제한이 없으면 /images/supabase-proxy/… 같은 주소가
        // catch-all handler 에 닿기 전에 Supabase 로 프록시된다(afterFiles rewrite 가 동적 라우트보다 먼저다).
        source: '/:lang(en|ko|zh-cn|zh-tw|ja|id|es|bn|tl|th|vi|my)/supabase-proxy/:path*',
        destination: 'https://xtijtefcycoeqludlngc.supabase.co/:path*'
      }
    ];
  }
};

const sentryWebpackPluginOptions = {
  silent: sentryBuild.silent,
  hideSourceMaps: sentryBuild.hideSourceMaps,
  org: sentryBuild.org,
  project: sentryBuild.project,
  authToken: sentryBuild.authToken,
  // 릴리스 생성·finalize·커밋 연결까지 플러그인이 맡는다 (postbuild sentry-cli 없음)
  release: sentryBuild.release,
  widenClientFileUpload: sentryBuild.widenClientFileUpload,
  // 비활성 빌드: 소스맵 생성·업로드 생략 (authToken 도 없어 릴리스 생성 안 함)
  sourcemaps: sentryBuild.sourcemaps,
  // 각 청크에 `_sentryBundlerPluginAppKey:<key>` 메타데이터를 심는다.
  // withSentryConfig 최상위 옵션엔 없고 플러그인 옵션으로만 전달된다.
  unstable_sentryWebpackPluginOptions: {
    applicationKey: sentryBuild.applicationKey,
    // 코어의 플러그인 수준 disable — 비활성 빌드는 릴리스·커밋 연결·업로드 어떤 요청도 보내지 않는다
    disable: sentryBuild.pluginDisabled,
  },
};

module.exports = withSentryConfig(nextConfig, sentryWebpackPluginOptions);
