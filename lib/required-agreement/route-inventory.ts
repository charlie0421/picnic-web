/**
 * 필수 약관 동의 경로 분류표 (PICNIC-3353).
 *
 * 미들웨어 matcher 가 /api 를 제외하므로 회원 API 는 각 핸들러가 직접 동의를 판정한다.
 * app/api/**\/route.ts 와 'use server' 모듈은 모두 여기에 한 줄씩 있어야 한다
 * (__tests__/required-agreement/route-inventory.test.ts 가 파일 시스템과 대조한다).
 *
 * 분류 규칙:
 * - MEMBER: 로그인한 회원의 정보를 읽거나 쓴다. 인증·탈퇴 확인 바로 뒤에 requireAgreementForUser 를 부른다(D6).
 * - SETTLEMENT: 이미 시작한 결제의 정산을 끝낸다. 막으면 돈은 나갔는데 지급이 멈출 수 있다.
 * - SELF_RIGHTS: 로그인·로그아웃·탈퇴. 동의하지 않는 회원도 쓸 수 있어야 한다.
 * - PUBLIC: 세션 없이 답한다(관리자 분기는 관리자 플래그만 읽는다).
 * - INTERNAL: 비밀 값으로 인증하는 서버 간 경로.
 */
export type RouteKind = 'MEMBER' | 'SETTLEMENT' | 'SELF_RIGHTS' | 'PUBLIC' | 'INTERNAL';

/** gateIn: 판정이 다른 파일에 있을 때 그 파일(저장소 기준 경로). */
export interface RouteEntry {
  kind: RouteKind;
  reason: string;
  gateIn?: string;
}

const HOSTED_ORDER_ENTRY = 'lib/payment/portone-hosted/order-entry.ts';

export const ROUTE_INVENTORY: Readonly<Record<string, RouteEntry>> = Object.freeze({
  // ── 회원 기능 ──
  'app/api/vote/submit/route.ts': { kind: 'MEMBER', reason: '투표(voting-v2)로 회원 재화를 쓴다.' },
  'app/api/user/wallet/route.ts': { kind: 'MEMBER', reason: '회원 지갑 잔액을 읽는다.' },
  'app/api/user/wallet/expiring-bonus/route.ts': { kind: 'MEMBER', reason: '회원의 소멸 예정 보너스를 읽는다.' },
  'app/api/user/wallet/history/route.ts': { kind: 'MEMBER', reason: '회원 재화 내역을 읽는다(관리자 전용이지만 본인 내역이다).' },
  'app/api/user/profile/route.ts': { kind: 'MEMBER', reason: '회원 프로필·잔액을 응답에 싣는다(D7, 경로 전체).' },
  'app/api/payment/orders/route.ts': { kind: 'MEMBER', reason: '결제 시작: 서버 주문을 만든다.' },
  'app/api/payment/orders/[orderId]/portone/hosted/checkout/route.ts': {
    kind: 'MEMBER',
    reason: '결제 시작: 결제창 설정을 내준다. 판정은 공용 핸들러의 checkout 분기에 있다.',
    gateIn: HOSTED_ORDER_ENTRY,
  },
  'app/api/payment/paypal/create-order/route.ts': { kind: 'MEMBER', reason: '결제 시작: PayPal 주문을 만든다.' },
  'app/api/payment/portone/confirm/route.ts': {
    kind: 'MEMBER',
    reason: '결제 시작(예전 SDK 승인). 지금은 꺼져 있지만 다시 켜도 동의 전에는 승인하지 않는다.',
  },
  'app/api/storage/signed-url/route.ts': { kind: 'MEMBER', reason: '회원 미디어의 서명 URL 을 만든다.' },
  'app/api/uploads/presign/route.ts': { kind: 'MEMBER', reason: '회원 업로드용 S3 서명을 만든다.' },
  'app/api/qna/messages/route.ts': { kind: 'MEMBER', reason: '문의 메시지를 쓴다(D8).' },
  'app/actions/qna.ts': { kind: 'MEMBER', reason: '서버 액션: 문의 스레드를 만든다(D8).' },
  'lib/payment/portone-hosted/review-window.ts': { kind: 'MEMBER', reason: '서버 액션: 심사 계정의 TEST 결제창을 연다(결제 시작).' },
  'app/api/kpop-chart/fandom/route.ts': {
    kind: 'MEMBER',
    reason:
      '혼합 경로. 검색·공개 집계 분기는 세션 없이 답한다. 캠페인 목록·캠페인 보고서 분기는 회원 세션으로 비공개 캠페인 자료를 받으므로 판정한다.',
  },

  // ── 결제 정산 ──
  'app/api/payment/orders/[orderId]/portone/hosted/confirm/route.ts': {
    kind: 'SETTLEMENT',
    reason: '회원이 이미 연 결제창의 승인을 끝낸다. 막으면 승인이 끊긴다.',
  },
  'app/api/payment/orders/[orderId]/portone/hosted/lookup/route.ts': { kind: 'SETTLEMENT', reason: '기존 결제 시도를 조회·복구한다.' },
  'app/api/payment/orders/[orderId]/portone/hosted/status/route.ts': { kind: 'SETTLEMENT', reason: '기존 결제 시도의 상태를 읽는다.' },
  'app/api/payment/paypal/capture-order/route.ts': { kind: 'SETTLEMENT', reason: '승인된 PayPal 주문을 정산하고 지급한다.' },
  'app/api/payment/portone/verify/route.ts': { kind: 'SETTLEMENT', reason: '예전 결제 영수증을 검증한다.' },
  'app/api/payment/portone/webhook/route.ts': { kind: 'SETTLEMENT', reason: 'PortOne 서명으로 인증하는 정산 웹훅.' },
  'app/api/payment/portone/callback/route.ts': { kind: 'SETTLEMENT', reason: '결제 복귀 리디렉션.' },
  'app/api/payment/toss/result/route.ts': { kind: 'SETTLEMENT', reason: '결제 복귀 리디렉션.' },

  // ── 본인 권리 ──
  'app/api/auth/apple/route.ts': { kind: 'SELF_RIGHTS', reason: 'Apple 로그인.' },
  'app/api/auth/callback/route.ts': { kind: 'SELF_RIGHTS', reason: 'OAuth 복귀·세션 저장.' },
  'app/api/auth/exchange-code/route.ts': { kind: 'SELF_RIGHTS', reason: 'OAuth 코드 교환.' },
  'app/api/auth/google/route.ts': { kind: 'SELF_RIGHTS', reason: 'Google 로그인 시작.' },
  'app/api/auth/kakao/route.ts': { kind: 'SELF_RIGHTS', reason: 'Kakao 로그인·연결 해제.' },
  'app/api/auth/logout/route.ts': { kind: 'SELF_RIGHTS', reason: '로그아웃.' },
  'app/api/auth/register/route.ts': { kind: 'SELF_RIGHTS', reason: '가입(빈 경로).' },
  'app/api/auth/review-login/route.ts': { kind: 'SELF_RIGHTS', reason: '결제 심사 계정 로그인.' },
  'app/api/auth/session/route.ts': { kind: 'SELF_RIGHTS', reason: '현재 세션 확인(로그인 상태 판단).' },
  'app/api/auth/v1/callback/route.ts': { kind: 'SELF_RIGHTS', reason: 'OAuth 복귀 전달.' },
  'app/api/auth/verify/route.ts': { kind: 'SELF_RIGHTS', reason: '세션 유효성 확인.' },
  'app/actions/auth.ts': { kind: 'SELF_RIGHTS', reason: '서버 액션: 소셜 로그인 시작.' },
  'app/api/account/self-delete/route.ts': {
    kind: 'SELF_RIGHTS',
    reason: '본인 탈퇴(D9). 동의하지 않는 회원도 탈퇴할 수 있어야 하므로 동의 상태를 보지 않는다.',
  },

  // ── 공개 ──
  'app/api/[...slug]/route.ts': { kind: 'PUBLIC', reason: '없는 API 의 404.' },
  'app/api/banners/route.ts': { kind: 'PUBLIC', reason: '배너 콘텐츠.' },
  'app/api/popups/route.ts': { kind: 'PUBLIC', reason: '팝업 콘텐츠.' },
  'app/api/kpop-chart/route.ts': { kind: 'PUBLIC', reason: '공개 차트.' },
  'app/api/kpop-chart/business/route.ts': { kind: 'PUBLIC', reason: '비로그인 사업 문의 접수.' },
  'app/api/proxy-image/route.ts': { kind: 'PUBLIC', reason: '이미지 프록시.' },
  'app/api/qna/categories/route.ts': { kind: 'PUBLIC', reason: '문의 분류 목록.' },
  'app/api/replay/eligibility/route.ts': { kind: 'PUBLIC', reason: 'Sentry Replay 설정.' },
  'app/api/vote/[id]/detail/route.ts': { kind: 'PUBLIC', reason: '투표 상세. 숨김 투표는 관리자 플래그만 읽는다.' },
  'app/api/vote/results/route.ts': { kind: 'PUBLIC', reason: '투표 결과.' },
  'app/api/votes/route.ts': { kind: 'PUBLIC', reason: '투표 목록. 관리자 분기는 관리자 플래그만 읽는다.' },
  'components/server/star-candy/StarCandyProductsFetcher.tsx': {
    kind: 'PUBLIC',
    reason: "'use server' 가 붙은 서버 컴포넌트. 공개 상품 목록과 심사 계정 여부만 낸다.",
  },
});
