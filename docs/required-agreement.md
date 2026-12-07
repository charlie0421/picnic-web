# 필수 약관 동의 (PICNIC-3353) 운영 문서

## 1. 개요

- 웹은 로그인한 회원이 이용약관과 개인정보 처리방침에 모두 동의해야 회원 기능을 열어 준다.
- 대상은 두 문서의 동의가 저장되지 않은 로그인 회원이다. 로그인하지 않은 방문자는 대상이 아니다.
- 저장된 동의는 서버 RPC 가 소유한다. 웹은 동의를 만들거나 고치지 않는다.
  - `get_required_agreement_status()`: 현재 사용자의 상태를 읽는다.
  - `submit_required_agreement(p_terms_accepted, p_privacy_accepted)`: 회원이 고른 동의를 저장한다.
  - 두 RPC 는 `{ user_id, agreed, terms, privacy }` 를 돌려준다. 웹은 같은 사용자이고 `agreed` 가 `true` 이며 두 시각이 모두 있을 때만 동의 완료로 본다(`lib/required-agreement/contract.ts`).
- 웹은 두 RPC 를 항상 요청 사용자의 세션 클라이언트로 부른다. `service_role` 로 부르지 않는다.

## 2. 판정 위치

1. **화면 판정(미들웨어)**: `middleware.ts` 가 로그인한 화면 요청(면제 경로 제외, 4절)의 상태를 읽고 `lib/required-agreement/page-gate.ts` 의 `decidePageGate` 로 판정한다.
   - 상태 조회는 탈퇴 확인(`user_profiles.deleted_at`)과 함께 보낸다. 탈퇴 판정이 먼저다. 탈퇴 계정에는 동의 판정을 하지 않는다.
   - 미들웨어 matcher 는 `/api/` 를 제외한다. 그래서 API 는 아래 2번이 맡는다.
2. **회원 API 판정**: 회원 API 는 `lib/required-agreement/server.ts` 의 `requireAgreementForUser(supabase, userId)` 를 직접 부른다. 결과가 `null` 이면 통과다. 아니면 그 응답을 그대로 돌려준다.
3. **서버 액션**: 서버 액션은 페이지 주소로 가는 POST 다.
   - 첫째 층: 미들웨어가 GET·HEAD 가 아닌 요청에 먼저 JSON 403/503 으로 답한다. 이때 액션은 실행되지 않는다.
   - 둘째 층: 액션도 `requireAgreementForUser` 를 부르고, 거절이면 `{ error, code }` 를 돌려준다(`app/actions/qna.ts`, `lib/payment/portone-hosted/review-window.ts`).
   - 브라우저: Next 클라이언트는 미들웨어의 JSON 응답을 일반 오류로 던진다. 호출부는 `redirectIfAgreementRequired()` 로 동의 상태를 다시 읽는다. 동의가 없거나 권한 거절이면 동의 화면을 연다(`app/[lang]/(mypage)/mypage/qna/new/qna-thread-action.ts`, `components/client/star-candy/PortOneReviewWindow.tsx`).

## 3. 응답 계약

모든 거절 본문은 `{ success: false, error, code }` 다. `error` 는 개발자용 영어 설명이다. 화면 문구는 브라우저가 `code` 로 고른다.

| 상태 | `code` | 뜻 | 추가 필드·헤더 |
|---|---|---|---|
| 401 | `UNAUTHORIZED` | 서버가 세션 JWT 를 거절했다. 다시 로그인한다. | - |
| 403 | `REQUIRED_AGREEMENT` | 동의가 없거나 불완전하다. | - |
| 403 | `ACCOUNT_INACTIVE` | 서버가 권한으로 거절했다(`42501`, 비활성 계정 등). | - |
| 503 | `REQUIRED_AGREEMENT_UNAVAILABLE` | 상태를 읽지 못했다. 다시 시도할 수 있다. | 본문 `retryable: true`, 헤더 `Retry-After: 5` |

- 캐시 헤더: API 판정(`server.ts`)은 `Cache-Control: no-store`, 미들웨어(`page-gate.ts`)는 `Cache-Control: private, no-store` 다. 미들웨어의 307 리디렉션도 `private, no-store` 다.
- `401 UNAUTHORIZED` 는 API 판정만 낸다. 미들웨어는 세션 거절을 조회 실패와 같게 다룬다.
- API 와 서버 액션은 리디렉션으로 답하지 않는다.

## 4. 경로 분류와 판정표

경로 분류는 `agreementPathKind` (`contract.ts`) 가 정한다. 언어 접두어를 뗀 뒤 첫 세그먼트로 비교한다. 그 아래의 모든 경로도 같은 분류다.

- **면제(exempt)**: `required-agreement`, `terms`, `privacy`, `login`, `review-login`, `auth`, `open-in-browser`. 상태 RPC 를 부르지 않는다.
- **회원(member)**: `mypage`, `ads`. 서버가 회원 정보를 읽어 응답에 싣는 화면이다. 해석할 수 없는 경로(풀 수 없는 인코딩, `.`·`..`, 인코딩된 `/`·`\`)도 회원으로 본다.
- **공개(public)**: 그 밖의 모든 화면. `/` 와 `/{lang}` 도 공개다.
- **화면이 아닌 경로**: `/api`, `/_next/`, `/_vercel/`, `/__nextjs`, `/supabase-proxy`(언어 접두어 포함), 정적 자산. 미들웨어는 이 경로에 상태 RPC 를 부르지 않는다(`isPageGatePath`).

| 상태 판정 | GET·HEAD | 그 밖의 메서드 |
|---|---|---|
| `agreed` | 통과 | 통과 |
| `required` | 307 → `/{lang}/required-agreement?returnTo=…` | 403 `REQUIRED_AGREEMENT` |
| `forbidden` | 307 → `/{lang}/required-agreement?reason=inactive` (`returnTo` 없음) | 403 `ACCOUNT_INACTIVE` |
| `unavailable`·`session-expired` | 회원 경로: 307 → `…?returnTo=…&reason=unavailable`. 공개 경로: 통과 | 503 `REQUIRED_AGREEMENT_UNAVAILABLE` |

- `returnTo` 는 `safeReturnPath` 를 통과한 같은 사이트 경로만 싣는다. 외부 URL, `//`, 백슬래시, 제어 문자, `/api`, `/_next`, 면제 경로, 2048자 초과(인코딩한 길이 포함)는 기본값 `/{lang}` 로 바뀌고 생략된다.
- **Auth 일시 장애**: `getClaims` 가 사용자를 주지 않았는데 세션 쿠키가 있고 오류가 일시 장애이면(`AuthRetryableFetchError`, 상태 0·408·429·5xx), 미들웨어는 `unavailable` 로 판정한다(`claimsFailureGate`). 세션 쿠키가 없거나 다른 오류이면 로그인하지 않은 요청으로 통과한다.
- **조회 시간 제한**: `middleware.ts` 의 `AGREEMENT_GATE_TIMEOUT_MS = 2000` (2초). 이 안에 상태를 읽지 못하면 `unavailable` 이다.
- Supabase 환경 변수가 없으면 미들웨어는 판정하지 않고 통과한다.

## 5. 새 경로를 만들 때

1. 새 `app/api/**/route.ts` 와 새 `'use server'` 모듈은 `lib/required-agreement/route-inventory.ts` 의 `ROUTE_INVENTORY` 에 한 줄씩 등록한다. 분류는 `MEMBER`, `SETTLEMENT`, `SELF_RIGHTS`, `PUBLIC`, `INTERNAL` 중 하나이고, 이유를 적는다. 등록하지 않으면 `__tests__/required-agreement/route-inventory.test.ts` 가 실패한다.
2. `MEMBER` 경로는 인증과 탈퇴 확인 바로 뒤, 업무 조회·쓰기·외부 호출 앞에서 `requireAgreementForUser` 를 부른다. 판정이 다른 파일에 있으면 `gateIn` 에 그 파일을 적는다. `MEMBER` 가 아닌 경로는 이 함수를 부르지 않는다.
3. 서버에서 세션을 읽어 회원 정보를 응답에 싣는 새 화면(page·layout)은 `/mypage` 아래에 둔다. 공개 경로에 두어야 하면 `__tests__/required-agreement/member-page-inventory.test.ts` 의 `PUBLIC_SESSION_EXCEPTIONS` 에 이유와 함께 추가한다. 이유는 회원 정보를 응답에 싣지 않는 근거여야 한다.
4. 새 `page.tsx` 는 `scripts/rendering-modes.js` 에 항목을 추가한다.
5. 판정을 거치는 엔드포인트를 브라우저에서 새로 부르면 `lib/required-agreement/handle-required-agreement.ts` 를 쓴다.
   - `fetch` 응답: `isRequiredAgreementResponse(status, body)` 이면 `redirectToRequiredAgreement()` 를 부르고 멈춘다.
   - 서버 액션 결과: `isRequiredAgreementResult(result)` 이면 같은 방법으로 멈춘다. 액션 호출이 예외로 실패하면 `redirectIfAgreementRequired()` 를 부른다.
   - 거절된 쓰기를 다시 보내거나 대기열에 넣지 않는다. 동의 뒤에는 회원이 직접 다시 실행한다.

## 6. 동의 화면과 본인 탈퇴

동의 화면: `/{lang}/required-agreement` (`components/client/auth/required-agreement/*`). 서버에서 세션을 읽지 않는 정적 셸이고, 상태는 브라우저가 사용자 토큰으로 읽는다.

- 체크박스 두 개(이용약관, 개인정보 처리방침)는 해제 상태로 시작한다. 두 값이 모두 `true` 일 때만 제출한다.
- 제출 직전에 저장된 세션을 다시 읽는다. 계정이 바뀌었거나 로그아웃했으면 제출하지 않는다.
- 제출 응답이 동의 완료이면 상태를 따로 다시 읽는다. 두 결과가 같을 때만 저장으로 본다. 결과를 확인하지 못하면 저장됐다고도, 실패했다고도 단정하지 않고 다시 시도 버튼을 보여 준다.
- 저장을 확인하면 `returnTo` 의 안전한 같은 사이트 경로로 하드 이동한다(`window.location.replace`). 미들웨어가 다시 판정한다.
- 창 포커스, 화면 표시(`visibilitychange`), 뒤로 가기 캐시 복원(`pageshow`) 때 세션을 다시 읽는다. 계정이 바뀌었으면 입력을 버리고 새 계정의 상태를 읽는다. 로그아웃했으면 로그인 화면으로 간다.
- `reason` 매개변수가 있으면 상태가 동의 완료여도 자동으로 돌아가지 않는다. `계속하기` 버튼을 보여 준다. 미들웨어만 실패하는 동안 자동 왕복을 막는다.
- 화면의 상태 조회가 권한 거절(`42501`)이면 로그아웃만 제공한다. 로그아웃은 기존 `useLogout` 을 쓴다.

본인 탈퇴: `POST /api/account/self-delete` (`app/api/account/self-delete/route.ts`). 동의 전에도 열려 있고 동의 상태를 보지 않는다. 화면은 안내 확인 체크박스와 탈퇴 버튼의 두 단계로 요청한다. 서버는 다음 순서로 확인한다.

1. 같은 출처: `Origin` 이 요청 출처와 정확히 같아야 한다. `Sec-Fetch-Site` 는 없거나 `same-origin` 이어야 한다. 아니면 403 `CROSS_ORIGIN_REJECTED`.
2. `Content-Type` 이 `application/json` 이 아니면 415.
3. 토큰은 요청 쿠키에서 읽기만 하고 갱신하지 않는다. 만료·무효 토큰은 401 `UNAUTHORIZED`. Auth 일시 장애는 503 `AUTH_UNAVAILABLE`(`Retry-After: 5`).
4. 본문은 정확히 `userId`, `sessionId`, `confirmation` 세 키다. 아니면 400 `INVALID_REQUEST`. `userId` 가 토큰의 사용자와 다르면 403 `SELF_ONLY`.
5. 세션 결속: `sessionId` 가 토큰의 `session_id` 와 다르면 409 `SESSION_CHANGED`.
6. `confirmation` 이 `DELETE_MY_ACCOUNT` 가 아니면 400 `CONFIRMATION_REQUIRED`.
7. 결제 심사 계정(심사 사용자 id, 또는 `PORTONE_REVIEW_LOGIN_EMAIL` 과 같은 이메일)은 403 `SELF_DELETE_NOT_ALLOWED`.
8. `delete-user` Edge Function 을 사용자 본인의 Bearer 토큰으로 부른다. 성공이면 200 `{ success: true }`.

응답은 `Set-Cookie` 를 싣지 않고, 서버는 `signOut` 하지 않는다. 늦은 응답이 같은 브라우저의 다른 계정 세션을 지우지 않게 하기 위해서다. 로컬 세션은 화면이 같은 세션일 때만 지운다.

## 7. 출시 전 확인

1. 배포가 쓰는 Supabase 프로젝트에 두 RPC 가 있는지 확인한다. 없으면 상태 조회가 실패한다. 웹은 회원 API 에 503 으로 답하고, 회원 화면을 동의 화면(`reason=unavailable`)으로 보낸다.
2. 결제 심사 계정(`PORTONE_REVIEW_LOGIN_EMAIL`)으로 로그인해 직접 동의를 제출했는지 확인한다. 면제되는 계정은 없다. 동의 전에는 심사 결제창(`openReviewWindow`)도 열리지 않는다.
3. Vercel Preview 환경이 운영 Supabase 프로젝트를 쓰는지 확인한다. 운영 프로젝트를 쓰면 Preview 배포에서 한 동의 제출과 본인 탈퇴는 실제 운영 데이터에 반영된다.
4. 동의하지 않은 회원은 배포 뒤 로그인 상태의 다음 화면 요청에서 동의 화면을 본다. 운영 공지가 필요한지 정한다.

## 8. 알려진 한계

- 브라우저가 Supabase 를 직접 부르는 요청과 `/supabase-proxy` 요청은 웹이 판정하지 않는다. 이 차단은 공용 서버(Supabase) 단계의 몫이다.
- 결제 정산 경로(`SETTLEMENT`)는 막지 않는다. 그래서 회원이 PayPal 에서 직접 만든 주문도 `/api/payment/paypal/capture-order` 로 정산될 수 있다.
- FCM 토큰 등록과 프로필 언어 저장은 회원 프로필(`/api/user/profile` 200)이 로드됐을 때만 한다.
  - 프로필 로드가 한 번 실패하면 FCM 등록은 프로필이 다시 로드될 때(다음 페이지 로드)까지 기다린다.
  - 기기 언어 저장은 `locale` 쿠키가 없는 첫 방문에만 시도한다. 그때 프로필이 없으면 저장을 건너뛰고, 쿠키가 이미 생겨 다시 시도하지 않는다. 회원이 언어를 바꿀 때의 저장은 그 시점에 프로필이 로드돼 있을 때만 한다.
- 로그인한 화면 요청마다 상태 RPC 가 한 번 더 나간다. 면제 경로와 화면이 아닌 경로는 제외한다.

## 9. 되돌리기

- 이 변경은 웹 코드만 바꾼다. DB 변경은 없다.
- 배포를 이전 버전으로 되돌리면 이전 동작이 돌아온다.
- 이미 저장된 동의는 서버에 그대로 남는다.
