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
2. **회원 API 판정**: 회원 API 는 `lib/required-agreement/server.ts` 의 `requireAgreementForUser(supabase, userId)` 를 직접 부른다. 결과가 `null` 이면 통과다. 아니면 그 응답을 그대로 돌려준다. 상태 RPC 가 5초(`AGREEMENT_READ_TIMEOUT_MS`) 안에 답하지 않으면 결과는 503 `REQUIRED_AGREEMENT_UNAVAILABLE` 이다.
3. **서버 액션**: 서버 액션은 페이지 주소로 가는 POST 다.
   - 첫째 층: 미들웨어가 GET·HEAD 가 아닌 요청에 먼저 JSON 403/503 으로 답한다. 이때 액션은 실행되지 않는다.
   - 둘째 층: 액션도 `requireAgreementForUser` 를 부르고, 거절이면 `{ error, code }` 를 돌려준다(`app/actions/qna.ts`, `lib/payment/portone-hosted/review-window.ts`).
   - 브라우저: Next 클라이언트는 미들웨어의 JSON 응답을 일반 오류로 던진다. 호출부는 `redirectIfAgreementRequired()` 로 동의 상태를 다시 읽는다. 동의가 없거나 권한 거절이면 동의 화면을 연다(`app/[lang]/(mypage)/mypage/qna/new/qna-thread-action.ts`, `components/client/star-candy/PortOneReviewWindow.tsx`).
     - 이 함수는 `redirectToRequiredAgreement()` 가 `true` 를 돌려줄 때(5절)만 `'redirected'` 를 돌려준다.
     - 이 화면이 동의 화면으로 갈 수 없으면(면제 경로, 차트 호스트) 이동하지 않고 `'unavailable'` 을 돌려준다. 그러면 호출부는 평소의 일시 오류 상태를 보여 준다. QnA 작성은 `REQUIRED_AGREEMENT_UNAVAILABLE` 의 일시 오류 문구를, 심사 결제창은 평소의 실패 문구를 보여 준다.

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
  - 숏폼 광고 플레이어(`/ads/shortform/player`, `app/(bare)/ads/shortform/player/page.tsx`)는 서버에서 회원 정보를 읽지 않는 클라이언트 화면이다. 이 화면은 광고를 발급받기 전에 동의 상태를 직접 읽는다. 보상 요청은 화면을 열 때의 이 판정과 발급 사용자 고정에 기댄다(8절).
- **공개(public)**: 그 밖의 모든 화면. `/` 와 `/{lang}` 도 공개다.
- **화면이 아닌 경로**: `/api`, `/_next/`, `/_vercel/`, `/__nextjs`, `/supabase-proxy`(언어 접두어 포함), 정적 자산. 미들웨어는 이 경로에 상태 RPC 를 부르지 않는다(`isPageGatePath`).

| 상태 판정 | GET·HEAD | 그 밖의 메서드 |
|---|---|---|
| `agreed` | 통과 | 통과 |
| `required` | 307 → `/{lang}/required-agreement?returnTo=…` | 403 `REQUIRED_AGREEMENT` |
| `forbidden` | 307 → `/{lang}/required-agreement?reason=inactive` (`returnTo` 없음) | 403 `ACCOUNT_INACTIVE` |
| `unavailable`·`session-expired` | 회원 경로: 307 → `…?returnTo=…&reason=unavailable`. 공개 경로: 통과 | 503 `REQUIRED_AGREEMENT_UNAVAILABLE` |

- `returnTo` 는 `safeReturnPath` 를 통과한 같은 사이트 경로만 싣는다. 외부 URL, `//`, 백슬래시, 제어 문자, `/api`, `/_next`, 면제 경로, 2048자 초과(인코딩한 길이 포함)는 기본값 `/{lang}` 로 바뀌고 생략된다.
- **사용자를 확인하지 못한 요청**: 세션 쿠키가 있는데 `getClaims` 가 사용자를 주지 않으면, 미들웨어는 로그아웃이 확실할 때만 로그인하지 않은 요청으로 통과시킨다(`claimsFailureGate`, `isDefinitelySignedOut`). 로그아웃이 확실한 경우는 다음 셋이다.
  - `getClaims` 가 오류 없이 사용자도 주지 않았다.
  - 오류 이름이 `AuthSessionMissingError` 또는 `AuthInvalidJwtError` 다.
  - 오류의 `code` 가 다음 Auth 오류 코드 중 하나다(`page-gate.ts` 의 `SIGNED_OUT_AUTH_CODES`): `bad_jwt`, `session_not_found`, `session_expired`, `refresh_token_not_found`, `refresh_token_already_used`, `user_not_found`, `user_banned`. 상태 코드로는 판정하지 않는다.

  그 밖의 결과는 `unavailable` 로 판정한다. 던져진 예외, `AuthUnknownError`, `AuthRetryableFetchError`, 5xx 가 여기에 든다. 목록에 없는 코드의 4xx 와 코드 없는 4xx(예: 409 `conflict`, 코드 없는 `AuthRefreshDiscardedError`)도 여기에 든다. 이런 4xx 는 같은 쿠키로 다시 읽으면 사용자가 나올 수 있다. 통과시키면 미들웨어는 원래 세션 쿠키를 그대로 넘기고, 회원 화면은 서버에서 사용자를 다시 읽는다. 그러면 회원 화면을 동의 확인 없이 그릴 수 있다. 세션 쿠키가 없는 요청은 이 변경 전과 같이 통과한다. `/api/kpop-chart/fandom` 도 같은 규칙으로 403 `forbidden` 과 503 중 하나를 고른다(5절).
- **조회 시간 제한**: 미들웨어는 2초(`middleware.ts` 의 `AGREEMENT_GATE_TIMEOUT_MS`), 회원 API 는 5초(`server.ts` 의 `AGREEMENT_READ_TIMEOUT_MS`)다. 이 안에 상태를 읽지 못하면 `unavailable` 이다.
- **차트 호스트(`chart.picnic.fan`)**: 미들웨어의 차트 호스트 분기가 화면 판정보다 먼저 답한다. 그래서 이 호스트의 차트 화면(`/{lang}/charts`, `/{lang}/charts/business`, `/{lang}/charts/artists`)에는 화면 판정이 없다.
  - 차트 화면은 서버에서 세션을 읽지 않는다. 회원 전용 캠페인 자료는 `/api/kpop-chart/fandom` 이 판정한 뒤에만 준다.
  - 이 호스트는 차트 화면이 아닌 화면 요청을 `www.picnic.fan` 의 같은 경로로 보낸다. 동의 화면 요청도 그렇게 간다.
  - 그래서 브라우저는 이 호스트에서 동의 화면으로 자동 이동하지 않는다. 세션 쿠키가 호스트 전용이라, 주 호스트로 간 요청에는 거절된 세션이 실리지 않기 때문이다. `redirectToRequiredAgreement()` 는 이 호스트에서 아무것도 하지 않는다(5절).
  - 팬덤 탐색기(`components/charts/FandomExplorer.tsx`)는 `/api/kpop-chart/fandom` 이 403 `REQUIRED_AGREEMENT` 로 답하면 그 자리에 안내를 보인다. 안내에는 동의 화면 링크(`/{lang}/required-agreement`, 새 탭, `returnTo` 없음)와 다시 시도 버튼이 있다. 권한 없음 문구와 기업용 링크는 보이지 않는다.
  - 안내 문구(`kpop_fandom.agreementRequired`)는 이 화면에 로그인한 계정으로 Picnic 사이트나 앱에서 필수 약관에 동의하라고 알린다. 세션은 호스트마다 따로다. 그래서 차트 호스트와 주 사이트에 서로 다른 계정이 로그인해 있을 수 있다.
  - 동의는 계정별로 서버에 저장된다. 그래서 같은 계정이 주 사이트나 앱에서 동의하면 다시 시도가 성공한다.
- Supabase 환경 변수가 없으면 미들웨어는 판정하지 않고 통과한다.

## 5. 새 경로를 만들 때

1. 새 `app/api/**/route.ts` 와 새 `'use server'` 모듈은 `lib/required-agreement/route-inventory.ts` 의 `ROUTE_INVENTORY` 에 한 줄씩 등록한다. 분류는 `MEMBER`, `SETTLEMENT`, `SELF_RIGHTS`, `PUBLIC`, `INTERNAL` 중 하나이고, 이유를 적는다. 등록하지 않으면 `__tests__/required-agreement/route-inventory.test.ts` 가 실패한다.
2. `MEMBER` 경로는 인증과 탈퇴 확인 바로 뒤, 업무 조회·쓰기·외부 호출 앞에서 `requireAgreementForUser` 를 부른다. 판정이 다른 파일에 있으면 `gateIn` 에 그 파일을 적는다. `MEMBER` 가 아닌 경로는 이 함수를 부르지 않는다.
   - 공개 분기와 회원 분기가 함께 있는 경로는 `MEMBER` 로 등록하고 회원 분기에서만 판정한다. 회원 분기는 `auth.getUser()` 로 사용자를 확인한 뒤 판정한다. 공개 분기는 상태 RPC 를 부르지 않는다(`app/api/kpop-chart/fandom/route.ts`).
   - 사용자를 확인하지 못했을 때 로그아웃이 확실하면(`isDefinitelySignedOut`) 그 경로의 기존 비로그인 응답으로 답한다. 확실하지 않으면(Auth 장애, 목록에 없는 코드나 코드 없는 4xx 등, 4절) 일시 오류(503)로 답한다. 두 경우 모두 상태 RPC 와 업무 조회를 부르지 않는다.
3. 서버에서 세션을 읽어 회원 정보를 응답에 싣는 새 화면(page·layout)은 `/mypage` 아래에 둔다. 공개 경로에 두어야 하면 `__tests__/required-agreement/member-page-inventory.test.ts` 의 `PUBLIC_SESSION_EXCEPTIONS` 에 이유와 함께 추가한다. 이유는 회원 정보를 응답에 싣지 않는 근거여야 한다.
4. 새 `page.tsx` 는 `scripts/rendering-modes.js` 에 항목을 추가한다.
5. 판정을 거치는 엔드포인트를 브라우저에서 새로 부르면 `lib/required-agreement/handle-required-agreement.ts` 를 쓴다.
   - `fetch` 응답: `isRequiredAgreementResponse(status, body)` 이면 `redirectToRequiredAgreement()` 를 부르고 멈춘다.
     - 이 함수는 이동을 시작했거나 중복 방지 시간(3초) 안이면 `true` 를 돌려준다. 면제 경로, 차트 호스트, `location` 이 없는 환경에서는 아무것도 하지 않고 `false` 를 돌려준다.
     - 차트 호스트에서 돌 수 있는 호출부는 `false` 일 때 자기 안내를 보인다(4절의 팬덤 탐색기).
   - 서버 액션 결과: `isRequiredAgreementResult(result)` 이면 같은 방법으로 멈춘다. 액션 호출이 예외로 실패하면 `redirectIfAgreementRequired()` 를 부른다.
     - `'redirected'` 이면 멈춘다. `'unavailable'` 이면 호출부의 일시 오류 상태를 보여 준다. 면제 경로나 차트 호스트에서는 동의가 없어도 `'unavailable'` 이다(2절). `'not-required'` 이면 원래 오류를 그대로 처리한다.
   - 거절된 쓰기를 다시 보내거나 대기열에 넣지 않는다. 동의 뒤에는 회원이 직접 다시 실행한다.
6. 브라우저가 Supabase 로 회원 본인 자료를 직접 읽거나 쓰는 코드를 새로 만들면 프로필 확인 기록으로 막는다(8절).
   - 화면은 `useConfirmedProfileUserId` 로 기록을 구독한다. 쿼리에는 확인 기록과 같은 회원 id 를 직접 쓴다.
   - HTTP 요청은 `openMemberRequest(supabase, userId, { outer })`(`lib/supabase/member-request.ts`)로 연다. 결과가 `null` 이면 요청을 보내지 않는다.
   - 결과를 받으면 `await` 없이 바로 요청을 시작한다. 요청에는 결과의 `signal` 과 `authorization` 을 싣는다. PostgREST 요청은 `.abortSignal(signal)` 과 `.setHeader('Authorization', authorization)` 으로, `functions.invoke` 는 `signal` 과 `headers` 로 싣는다. `finally` 에서 `close()` 를 부른다.
   - 요청은 결과의 `race(요청)` 으로 기다린다. `race` 는 신호가 중단되면 SDK 의 답을 기다리지 않고 바로 `name` 이 `AbortError` 인 오류로 끝난다. 중단 뒤에 온 답은 버린다. 이 오류는 실패로 다루지 않는다(8절 "요청이 실제로 나가는 시점").
   - 화면 수명과 묶이지 않는 일회성 요청은 `createMemberRequestDeadline()` 의 신호(15초)를 `outer` 로 준다.
   - Realtime 구독은 `openMemberChannel`(`lib/supabase/member-realtime.ts`)로 연다. 채널의 핸들러는 `bind` 에서 붙인다. `subscribe()` 는 이 함수가 부른다. 구독을 시작한 뒤 90초(`MEMBER_REALTIME_CONNECT_WAIT_MS`) 안에 채널을 구독하지 못하면 이 함수가 구독을 멈춘다. 화면을 다시 마운트할 때까지 실시간 갱신은 없다.
   - `null` 로 건너뛴 요청과 기록을 잃어 중단한 요청은 실패로 다루지 않는다.

## 6. 동의 화면과 본인 탈퇴

동의 화면: `/{lang}/required-agreement` (`components/client/auth/required-agreement/*`). 서버에서 세션을 읽지 않는 정적 셸이고, 상태는 브라우저가 사용자 토큰으로 읽는다. 이 화면의 상태 조회, 제출, 본인 탈퇴 요청은 프로필 확인 기록(8절)을 보지 않는다. 기록은 동의한 회원에게만 생긴다.

- 화면은 세션의 계정을 계정 줄(`required_agreement_account_label`)로 보여 준다. 계정 줄의 값은 `lib/required-agreement/browser-identity.ts` 의 `accountLabel` 이다.
  - 이메일이 비어 있지 않은 문자열이면 이메일을 쓴다.
  - 이메일이 없으면 로그인 제공자가 준 `user_metadata` 의 `name`, `full_name`, `nickname`, `preferred_username`, `user_name` 을 이 순서로 본다. 각 값은 앞뒤 공백을 지우고 80 코드 포인트까지 자른다. 자른 값에 보이는 글자가 있는 첫 문자열을 쓴다.
    - 자른 값에 유니코드 서식 문자(`Cf`), 제어 문자(`Cc`), 기본 무시 문자(`Default_Ignorable_Code_Point`), 공백, 점자 빈칸(U+2800)만 남으면 그 값은 건너뛴다. 예: U+200B, U+2060, 한글 채움 문자 U+3164. 앞 80 코드 포인트가 이런 문자로 차 있으면 그 뒤에 보이는 글자가 있어도 건너뛴다.
    - 이 판정은 값을 고를 때만 쓴다. 보여 주는 값에서는 이 문자들을 지우지 않는다. 그래서 이름 속의 ZWJ(U+200D)는 그대로 남는다.
    - 브라우저가 유니코드 속성 정규식을 지원하지 않으면 이 판정을 하지 않는다. 이때는 앞뒤 공백을 지운 뒤 비어 있지 않은 첫 문자열을 쓴다.
  - 둘 다 없으면 로그인 제공자 이름과 사용자 id 의 앞 8자를 `{제공자} · {id 앞 8자}` 형식으로 쓴다(예: `Apple · 1a2b3c4d`). 제공자 이름은 고정 표에서 고른다: `google` → `Google`, `apple` → `Apple`, `kakao` → `Kakao`, `wechat` → `WeChat`. 제공자가 이 표에 없거나 값이 없으면 `ID {id 앞 8자}` 를 쓴다(8절).
    - 제공자 값은 세션 사용자의 `app_metadata.provider` 에서 읽는다. 그 값이 문자열이 아니면 액세스 토큰의 `app_metadata.provider` 클레임에서 읽는다.
    - 그래서 유효한 세션에서는 계정 줄의 값이 늘 있다.
  - 값은 글자로만 그린다. HTML 로 해석하지 않는다.
- 체크박스 두 개(이용약관, 개인정보 처리방침)는 해제 상태로 시작한다. 두 값이 모두 `true` 일 때만 제출한다.
- 제출 직전에 저장된 세션을 다시 읽는다. 계정이 바뀌었거나 로그아웃했으면 제출하지 않는다.
- 제출 응답이 동의 완료이면 상태를 따로 다시 읽는다. 두 결과가 같을 때만 저장으로 본다. 결과를 확인하지 못하면 저장됐다고도, 실패했다고도 단정하지 않고 다시 시도 버튼을 보여 준다.
- 화면이 저장된 세션을 읽는 데에는 10초의 시간 제한이 있다(`lib/required-agreement/browser-identity.ts` 의 `readBrowserIdentity`). 화면은 상태 조회, 제출, 본인 탈퇴 앞에서 세션을 읽는다.
  - 첫 조회나 다시 시도에서 시간을 넘기면 조회 실패 상태(다시 시도)다.
  - 제출 앞에서 시간을 넘기면 화면은 아무것도 보내지 않고 조회 실패 상태를 보여 준다.
  - 본인 탈퇴 앞에서 시간을 넘기면 화면은 아무것도 보내지 않고 탈퇴 실패 문구를 보여 준다.
- 브라우저의 RPC 호출에는 시간 제한이 있다(`lib/required-agreement/browser-transport.ts`). 상태 조회는 10초, 제출은 15초다.
  - 상태 조회가 시간을 넘기면 조회 실패 상태(다시 시도)다.
  - 제출이나 제출 뒤의 재조회가 시간을 넘기면 결과를 확인하지 못한 경우와 같다.
  - 웹은 제출을 자동으로 다시 보내지 않는다.
- 저장을 확인하면 `returnTo` 의 안전한 같은 사이트 경로로 하드 이동한다(`window.location.replace`). 미들웨어가 다시 판정한다.
- 창 포커스, 화면 표시(`visibilitychange`), 뒤로 가기 캐시 복원(`pageshow`) 때 세션을 다시 읽는다. 계정이 바뀌었으면 입력을 버리고 새 계정의 상태를 읽는다. 로그아웃했으면 로그인 화면으로 간다.
- `reason` 매개변수가 있으면 상태가 동의 완료여도 자동으로 돌아가지 않는다. `계속하기` 버튼을 보여 준다. 미들웨어만 실패하는 동안 자동 왕복을 막는다.
- 화면의 상태 조회가 실패하면 다시 시도와 로그아웃을 제공한다. 화면이 세션의 계정을 확인했으면 약관·개인정보 처리방침 링크와 본인 탈퇴도 제공한다. 이 상태에서는 동의 양식을 보여 주지 않는다.
  - 계정을 확인했으면 이 상태도 동의 양식 상태와 같은 계정 줄(값이 있을 때만)을 보여 준다. 계정이 바뀌었으면 계정 변경 안내(`required_agreement_error_session_changed`)도 보여 준다. 다른 탭에서 계정이 바뀐 뒤 새 계정의 조회가 실패해도 화면은 어느 계정인지 보여 준다.
- 화면의 상태 조회가 권한 거절(`42501`)이면 로그아웃만 제공한다. 로그아웃은 기존 `useLogout` 을 쓴다.

본인 탈퇴: `POST /api/account/self-delete` (`app/api/account/self-delete/route.ts`). 동의 전에도 열려 있고 동의 상태를 보지 않는다. 화면은 안내 확인 체크박스와 탈퇴 버튼의 두 단계로 요청한다. 동의 양식 상태와 조회 실패 상태 모두에서, 열린 탈퇴 확인 단계는 삭제될 계정을 계정 줄과 같은 값으로 보여 준다(값이 있을 때만). 서버는 다음 순서로 확인한다.

1. 같은 출처: `Origin` 이 요청 출처와 정확히 같아야 한다. `Sec-Fetch-Site` 는 없거나 `same-origin` 이어야 한다. 아니면 403 `CROSS_ORIGIN_REJECTED`.
2. `Content-Type` 이 `application/json` 이 아니면 415.
3. 토큰은 요청 쿠키에서 읽기만 하고 갱신하지 않는다. 만료·무효 토큰은 401 `UNAUTHORIZED`. Auth 일시 장애는 503 `AUTH_UNAVAILABLE`(`Retry-After: 5`).
4. 본문은 정확히 `userId`, `sessionId`, `confirmation` 세 키다. 아니면 400 `INVALID_REQUEST`. `userId` 가 토큰의 사용자와 다르면 403 `SELF_ONLY`.
5. 세션 결속: `sessionId` 가 토큰의 `session_id` 와 다르면 409 `SESSION_CHANGED`.
6. `confirmation` 이 `DELETE_MY_ACCOUNT` 가 아니면 400 `CONFIRMATION_REQUIRED`.
7. 결제 심사 계정(심사 사용자 id, 또는 `PORTONE_REVIEW_LOGIN_EMAIL` 과 같은 이메일)은 403 `SELF_DELETE_NOT_ALLOWED`.
8. `delete-user` Edge Function 을 사용자 본인의 Bearer 토큰으로 부른다. 성공이면 200 `{ success: true }`.

응답은 `Set-Cookie` 를 싣지 않고, 서버는 `signOut` 하지 않는다. 늦은 응답이 같은 브라우저의 다른 계정 세션을 지우지 않게 하기 위해서다.

탈퇴가 성공하면 화면이 로컬 세션을 정리한다(`lib/required-agreement/browser-identity.ts` 의 `clearSessionIfCurrent`).

- 화면은 세션 쿠키를 읽고, 탈퇴한 계정의 같은 세션(사용자 id 와 `session_id`)일 때만 지운다. 비교와 삭제는 한 번의 동기 처리다. SDK 의 `signOut` 은 부르지 않는다.
- 쿠키를 지웠거나 세션 쿠키가 없거나 읽을 수 없으면 로그인 화면으로 하드 이동한다.
- 다른 계정이나 다른 세션이 저장돼 있으면 쿠키를 지우지 않고 로그인 화면으로 보내지도 않는다. 화면은 저장된 세션의 상태를 다시 읽는다.

## 7. 출시 전 확인

1. 배포가 쓰는 Supabase 프로젝트에 두 RPC 가 있는지 확인한다. 없으면 상태 조회가 실패한다. 웹은 회원 API 에 503 으로 답하고, 회원 화면을 동의 화면(`reason=unavailable`)으로 보낸다.
2. 결제 심사 계정(`PORTONE_REVIEW_LOGIN_EMAIL`)으로 로그인해 직접 동의를 제출했는지 확인한다. 면제되는 계정은 없다. 동의 전에는 심사 결제창(`openReviewWindow`)도 열리지 않는다.
3. Vercel Preview 환경이 운영 Supabase 프로젝트를 쓰는지 확인한다. 운영 프로젝트를 쓰면 Preview 배포에서 한 동의 제출과 본인 탈퇴는 실제 운영 데이터에 반영된다.
4. 동의하지 않은 회원은 배포 뒤 로그인 상태의 다음 화면 요청에서 동의 화면을 본다. 운영 공지가 필요한지 정한다.

## 8. 알려진 한계

- 브라우저가 Supabase 를 직접 부르는 요청과 `/supabase-proxy` 요청은 웹이 판정하지 않는다. 이 차단은 공용 서버(Supabase) 단계의 몫이다.
- 결제 정산 경로(`SETTLEMENT`)는 막지 않는다. 그래서 회원이 PayPal 에서 직접 만든 주문도 `/api/payment/paypal/capture-order` 로 정산될 수 있다.
- 브라우저가 Supabase 로 회원 본인 자료를 직접 읽거나 쓰는 요청은 프로필 확인 기록이 현재 사용자를 가리키는 동안에만, 그 사용자의 세션 토큰으로 실제로 나간다. 이 확인은 브라우저의 동작이다. 서버의 거절이 아니다. 여기에 드는 요청은 다음과 같다.
  - FCM 토큰 등록(`register-push-token`, `components/layouts/FirebaseMessagingInitializer.tsx`)
  - 프로필 언어 저장(`user_profiles.language`): 첫 방문의 기기 언어 저장(`components/providers/LanguageSyncProvider.tsx`)과 회원이 언어를 바꿀 때의 저장(`hooks/useLocaleRouter.ts`)
  - 투표 상세 화면의 본인 투표 기록(`vote_pick`) 조회(`components/client/vote/detail/useVotePolling.ts`)
  - 헤더의 읽지 않은 알림 수(`user_notifications`) 조회(`hooks/useUnreadNotificationCount.ts`)
  - 알림 화면의 개인 알림 목록 조회와 읽음 처리(`user_notifications`, `app/[lang]/(mypage)/mypage/notifications/NotificationsClient.tsx`). 같은 목록의 방송 알림(`broadcast_notifications`) 조회도 개인 알림 조회와 같은 신호와 고정 토큰을 싣는다. 로그인 회원만 방송 알림을 읽을 수 있기 때문이다. 개인 알림 조회가 중단되면 방송 알림을 읽지 않는다. 방송 알림 조회가 중단되면 목록을 버린다.
  - 문의 목록·상세 화면의 문의 상태 변경 구독(Realtime `qna_threads`, `app/[lang]/(mypage)/mypage/qna/QnaClient.tsx`, `app/[lang]/(mypage)/mypage/qna/[thread_id]/QnaDetailClient.tsx`)
- **프로필 확인 기록**(`lib/supabase/auth-store-profile-confirmation.ts`): 그 사용자에 대해 `/api/user/profile` 이 성공했다는 기록이다. 그 경로는 동의하지 않은 회원을 거절한다. 그래서 이 기록이 브라우저의 동의 증거다.
  - 기록은 성공 응답(같은 사용자, 탈퇴하지 않은 계정)에서만 남는다. 그래서 개발 환경의 대체 프로필은 같은 id 라도 증거가 아니다.
  - 로드가 실패하거나, 로그아웃하거나, 사용자나 프로필이 바뀌면 기록을 지운다. 프로필 재로드가 실패하면 저장소 상태는 그대로이고 기록만 지워진다.
  - **세션 세대**: 브라우저 세션이 이 탭의 사용자에게서 떠나면 기록을 지우고 세션 세대를 하나 올린다(`invalidateProfileConfirmation`). 기록이 이미 비어 있어도 세대를 올린다. 세대는 내려가지 않는다. 세션이 떠난 것으로 보는 경우는 다음 넷이다.
    - SDK 가 `SIGNED_OUT` 을 알렸다(아래 리스너).
    - 인증 이벤트의 세션이 다른 사용자다(아래 리스너).
    - 요청 직전에 읽은 세션이 다른 사용자다(`openMemberRequest`, 아래 "요청이 실제로 나가는 시점").
    - Realtime 소켓이 받은 새 토큰이 다른 회원의 토큰이다(아래 Realtime 구독).
  - 프로필 로드는 요청을 보내기 전의 세대를 기억한다(`lib/supabase/auth-store-profile.ts`). 응답이 왔을 때 세대가 바뀌었으면 그 응답을 버린다("그 밖의 동작"). 그래서 세션이 바뀐 뒤에 온 늦은 성공 응답은 기록을 다시 만들지 않는다.
    - 이 대조가 필요한 이유: 쿠키에 토큰이 있는 경로에서는 로그아웃이나 다른 사용자의 로그인 뒤에도 저장소의 사용자가 그대로다. 그래서 사용자 비교만으로는 늦은 응답을 막지 못한다.
    - 세대가 바뀐 뒤에 시작한 로드는 그 전에 시작한 진행 중인 로드를 다시 쓰지 않는다.
    - 세대가 바뀐 뒤에 끝난 로드는 실패해도 기록을 지우지 않는다. 그때의 기록은 뒤의 로드가 남긴 것이다.
  - SDK 의 인증 이벤트도 기록을 지운다(`lib/supabase/auth-store.ts` 의 `syncProfileConfirmation`). 저장소는 Supabase 클라이언트를 만드는 두 경로에서 `onAuthStateChange` 리스너를 단다. 쿠키에 토큰이 있는 경로와, 토큰이 없고 로그인 화면도 아닌 경로다.
    - 리스너는 다음 둘 중 하나이면 기록을 지우고 세대를 올린다. 이벤트가 `SIGNED_OUT` 이다. 세션이 있고, 세션의 사용자가 기록의 사용자나 저장소의 사용자와 다르다. 저장소의 사용자와는 기록이 비어 있어도 비교한다.
    - 세션이 없는 다른 이벤트에서는 기록을 지우지 않는다. SDK 는 첫 세션 읽기가 일시 오류로 실패하면 `INITIAL_SESSION` 을 세션 없이 알린다. 이때 로그인은 유지된다. 세션이 실제로 없어지면 SDK 가 `SIGNED_OUT` 을 따로 보낸다.
    - 같은 사용자의 `SIGNED_IN`·`TOKEN_REFRESHED` 는 기록을 지우지 않는다.
    - 리스너는 기록을 동기로 지운다. 사용자를 다시 읽지 않는다. 그래서 감시자(아래)가 진행 중인 요청을 그 자리에서 끊는다.
    - 쿠키에 토큰이 있는 경로: 리스너는 기록만 맞춘다. 이 이벤트들에 다시 인증(`performInstantUserAuth`)하지 않고, 저장소 상태(세션·사용자·프로필)도 바꾸지 않는다. 탭으로 돌아올 때마다 오는 `SIGNED_IN` 에 다시 인증하지 않기 위해서다. 그래서 이 경로에서는 계정이 바뀌어도 저장소의 사용자와 프로필이 다음 페이지 로드에서야 바뀐 계정을 따른다.
    - 토큰이 없는 경로: 리스너는 첫 `await` 전에 기록을 맞춘다. 그 뒤에 기존 처리(`SIGNED_IN`·`TOKEN_REFRESHED` 때 다시 인증)를 한다.
  - 화면은 기록을 구독할 수 있다(`subscribeProfileConfirmation`, `hooks/useConfirmedProfileUserId.ts` 의 `useConfirmedProfileUserId`). 구독자는 기록을 바꾸는 호출 안에서 동기로 불린다.
- **요청을 시작하는 조건**: 각 요청은 시작할 때 다음 판정으로 회원을 확인한다.
  - `hasLoadedMemberProfile`(`lib/required-agreement/handle-required-agreement.ts`)은 저장소의 프로필 id 와 확인 기록이 모두 그 사용자일 때만 `true` 다. 투표 상세 화면의 본인 투표 기록 조회와 회원이 언어를 바꿀 때의 저장이 이 판정을 쓴다.
  - FCM 등록과 헤더의 알림 수 조회(`components/layouts/Header.tsx`)도 같은 두 조건을 쓴다. 두 곳은 기록을 구독하고, 기록이 바뀌면 다시 그린다.
  - 첫 방문의 기기 언어 저장은 같은 두 조건을 `getConfirmedProfileUserId()` 로 직접 비교한다.
  - 알림 화면과 문의 화면은 기록을 구독한다. 문의 화면은 기록이 있을 때만 상태 변경을 구독한다.
  - 알림 화면은 기록이 가리키는 사용자를 회원으로 본다. 회원을 고를 때 세션의 사용자는 쓰지 않는다. 그 회원의 개인 알림만 읽고, 그 회원의 알림만 읽음 처리한다. 기록이 생기거나 바뀌면 목록을 첫 페이지부터 다시 읽는다.
    - 알림 목록과 페이지 위치는 그 목록을 읽은 회원의 것이다. 기록이 없거나 다른 회원을 가리키면 화면은 같은 렌더에서 목록을 감춘다. 효과를 기다리지 않는다.
    - 첫 페이지 읽기는 진행 중인 읽기(이전 회원의 읽기 포함)를 중단하고 새로 시작한다. 다음 페이지는 같은 회원의 읽기가 진행 중이면 건너뛰고, 그 회원의 목록에만 붙인다. 늦게 온 이전 읽기의 답은 버린다.
    - 화면을 떠나면 진행 중인 목록 읽기를 중단한다. 읽음 처리는 화면을 떠나도 중단하지 않는다. 알림을 눌러 이동하는 동안에도 읽음 처리가 끝나야 하기 때문이다.
  - 다시 그리기는 기록이 지워진 뒤에 온다. 그래서 요청 직전에도 `getConfirmedProfileUserId()` 를 직접 비교한다. 알림 수 조회는 요청마다 직전에 비교하고, 기록이 지워진 뒤에 도착한 답은 버린다.
  - 본인 투표 기록 조회, 알림 수 조회, 개인 알림 목록 조회, 언어 저장은 확인 기록과 같은 회원 id 를 쿼리 조건에 직접 쓴다. 알림 읽음 처리는 그 회원의 알림일 때만 보낸다.
- **요청이 실제로 나가는 시점**: 요청 직전의 확인만으로는 틈이 남는다.
  - supabase-js 는 실제 `fetch` 전에 세션을 기다린다(`@supabase/supabase-js` 의 `src/lib/fetch.ts`, `getAccessToken`). 호출부가 `Authorization` 헤더를 줘도 같다. 이 사이에 기록이 지워져도 요청은 나간다.
  - 호출부가 `Authorization` 헤더를 주지 않으면 SDK 는 그때 저장된 세션의 토큰을 붙인다. 그 사이에 다른 탭이 세션을 바꾸면 다른 사용자의 토큰이 붙을 수 있다. 호출부가 준 `Authorization` 헤더는 SDK 가 바꾸지 않는다.
  - 그래서 위의 HTTP 요청은 모두 `openMemberRequest`(`lib/supabase/member-request.ts`)를 거친다. 이 함수는 다음 순서로 확인한다.
    1. 바깥 신호가 이미 중단됐거나 기록이 그 회원이 아니면 `null` 을 돌려준다. 세션을 읽지 않는다.
    2. `watchProfileConfirmation(userId, onLost)` 로 기록을 감시하기 시작한다. 바깥 신호가 중단되면 감시를 멈춘다.
    3. 저장된 세션을 읽는다(`auth.getSession()`). 기다리는 사이 기록을 잃거나 바깥 신호가 중단되면 세션 읽기의 답을 기다리지 않고 바로 `null` 을 돌려준다(`untilAborted`). 세션 읽기가 동기로 던지면 읽기 실패로 본다(4단계).
    4. 세션을 읽지 못했거나 액세스 토큰이 없으면 `null` 을 돌려준다. 이 요청만 건너뛴다. 세션 읽기 실패는 로그아웃이 아니므로 기록은 그대로 둔다.
    5. 세션의 사용자가 그 회원이 아니면 기록을 지우고 세대를 올린 뒤 `null` 을 돌려준다. 다른 탭의 로그인(서버 콜백의 쿠키 포함)은 SDK 이벤트 없이 세션만 바꿀 수 있기 때문이다.
    6. 모두 통과하면 중단 신호와 그 세션의 토큰(`Bearer <토큰>`)을 돌려준다.
  - 호출부는 결과를 받은 뒤 `await` 없이 바로 요청을 시작한다. PostgREST 요청은 `.abortSignal(signal)` 과 `.setHeader('Authorization', …)` 로, `register-push-token` 은 `functions.invoke` 의 `signal` 과 `headers` 로 신호와 토큰을 싣는다. 그래서 요청은 확인한 세션의 토큰으로만 나간다. 확인 뒤에 다른 탭에서 계정이 바뀌어도 바뀐 계정의 토큰으로 나가지 않는다.
  - 호출부는 요청을 결과의 `race` 로 기다린다(`untilAborted(요청, signal)`). 신호는 SDK 의 세션 대기를 끝내지 못한다. 신호는 실제 `fetch` 에만 닿는다. 세션 읽기는 오래 끝나지 않을 수 있다. 예를 들어 토큰 갱신이 인증 잠금을 쥔 채 네트워크 응답을 받지 못하는 경우다. `race` 는 신호가 중단되면 그 대기를 기다리지 않고 바로 `AbortError` 로 끝난다. 그래서 호출부는 신호가 중단되면 바로 다음 일을 한다.
    - 중단 뒤에 늦게 온 SDK 의 답은 버린다. 그 답은 상태를 바꾸지 않고, 오류 로그를 남기지 않고, 실패로 세지 않는다.
    - 투표 상세 화면: 공개 요청이 성공한 뒤 세션 읽기나 본인 투표 기록 읽기가 끝나지 않아도, 폴링 요청의 시간 초과(10초)에 그 차례를 끝내고 다음 공개 폴링을 예약한다.
    - 투표 상세 화면의 마감 새로고침: 마감 새로고침이 진행 중이면 새 마감 새로고침을 예약하지 않는다. 마감 새로고침은 진행 중인 폴링 차례를 중단한다. 중단된 차례는 바로 끝나고, 마감이 지났으므로 마감 새로고침을 예약하려 한다. 이 예약을 막지 않으면 두 마감 새로고침이 서로를 중단하며 상세 요청을 끝없이 보낸다. 진행 중인 마감 새로고침이 중단으로 끝나면(화면 숨김 제외) 그때 다시 예약한다.
    - 알림 화면: 읽음 처리는 15초 상한이 지나거나 기록을 잃으면 기다리지 않고 돌아온다. 알림을 눌렀을 때의 이동은 그 뒤에 이어진다. 중단한 읽음 처리는 오류 로그를 남기지 않고 목록도 바꾸지 않는다. 목록 읽기도 신호가 중단되면 바로 끝난다.
    - 헤더의 알림 수 조회: 중단된 차례는 다음 차례를 막지 않는다.
    - 언어 저장 두 곳: 15초 상한이 지나거나 기록을 잃으면 쓰기를 기다리지 않고 경고 없이 이어 간다. 회원이 언어를 바꿀 때는 번역 로드와 이동을 한다. 첫 방문의 기기 언어 저장은 언어 결정을 끝낸다.
    - FCM 등록: 기록을 잃거나 초기화를 정리하면 등록을 기다리지 않고 끝난다. 경고를 남기지 않고 `onMessage` 를 시작하지 않는다.
  - 기록이 그 회원이 아니게 되면 `onLost` 가 기록을 바꾸는 호출 안에서 동기로 한 번 불린다. `onLost` 는 요청의 신호를 중단한다. 감시자는 구독자보다 먼저 불린다. 바깥 신호가 중단되어도 요청의 신호가 중단된다.
  - 바깥 신호는 요청의 수명을 정한다. 화면에 묶인 요청은 그 화면의 신호를 쓴다(투표 폴링 요청, FCM 초기화, 알림 수 조회의 각 차례, 알림 목록 읽기). 화면 수명과 묶이지 않는 일회성 요청(알림 읽음 처리, 두 곳의 언어 저장)은 15초 상한 신호(`MEMBER_REQUEST_DEADLINE_MS`)를 쓴다. 상한이 지나면 요청을 중단하고 감시를 놓는다. 호출부도 그때 `race` 로 바로 이어 간다. 세션 읽기나 SDK 의 토큰 대기가 끝나지 않아도 감시가 쌓이지 않고 화면의 흐름이 멈추지 않게 하기 위해서다.
  - 이미 중단된 신호로 부른 `fetch` 는 요청을 보내지 않고 실패한다. 그래서 세션을 기다리는 사이에 기록이 지워져도 요청은 나가지 않는다.
  - 실제 전송이 시작된 뒤에 기록을 잃으면 중단은 응답을 버릴 뿐이다. 이미 보낸 요청은 서버에 닿을 수 있다.
  - `null` 로 건너뛴 요청과 기록을 잃어 중단한 요청은 실패로 다루지 않는다. 오류 로그를 남기지 않고, 받은 답도 쓰지 않는다.
    - 투표 상세 화면은 이때 본인 투표 기록 읽기만 멈추고 그 폴링 차례를 성공으로 센다. 공개 집계는 그 전에 이미 반영했다.
    - 폴링 요청 자체가 중단되면(시간 초과, 화면 숨김, 새 요청) 시간 초과는 실패로, 그 밖의 중단은 중단으로 센다.
  - 문의 상태 변경 구독은 `openMemberChannel`(`lib/supabase/member-realtime.ts`)로 연다.
    - 채널 참여(JOIN)는 다음 셋이 모두 참인 같은 동기 단계에서만 보낸다. 기록이 그 회원을 가리키고 세션의 사용자가 그 회원이다(`openMemberRequest`). 소켓이 이미 연결돼 있다. 소켓의 토큰(`accessTokenValue`)이 그 세션의 토큰이다.
    - 순서: 먼저 소켓이 연결되기를 기다린다. 이때는 세션을 읽지 않는다. 소켓이 연결된 뒤에 참여에 쓸 세션을 읽는다(`openMemberRequest`). 연결을 기다리는 사이 같은 회원의 토큰이 갱신되면 SDK 는 새 토큰을 소켓에 넣는다. 기다리기 전에 읽은 토큰은 그때 이미 만료됐을 수 있다. 그래서 기다리기 전에는 토큰을 읽지 않는다.
    - 소켓이 연결돼 있지 않으면 채널을 만들지 않고 기다린다. SDK 는 연결 전의 참여를 전송 버퍼에 두고 연결될 때 보낸다. 그 사이에 채널을 지워도 버퍼의 참여는 지워지지 않는다(`@supabase/phoenix` 의 `Socket.push`). 연결된 소켓에 보낸 참여는 버퍼를 거치지 않는다.
    - 250ms(`MEMBER_REALTIME_POLL_MS`)마다 연결 상태를 본다. 소켓이 완전히 닫혀 있을 때만 `connect()` 를 부른다. 연결 중이거나 닫는 중이면 부르지 않는다. SDK 가 그때의 `connect()` 를 무시하기 때문이다.
    - 비정상으로 끊긴 소켓은 SDK 가 다시 연결한다. 정상 종료(다른 구독의 정리, SDK 의 빈 연결 종료) 뒤에는 SDK 가 다시 연결하지 않는다. 그래서 소켓이 닫힌 채로 남으면 30초(`MEMBER_REALTIME_RECONNECT_MS`) 간격으로 `connect()` 를 다시 부른다. 한 구독은 `connect()` 를 3번(`MEMBER_REALTIME_MAX_CONNECTS`)까지만 부른다. 비정상으로 끊긴 소켓에서 SDK 는 `connect()` 를 부를 때마다 연결 핸들러를 더하고 세션을 읽지만, 연결은 시작하지 않기 때문이다.
    - 소켓의 토큰이 세션의 토큰과 다르면 `setAuth` 로 세션의 토큰을 넣는다. 예외: 소켓의 토큰이 같은 회원(`sub`)의 더 새로운 토큰이면 `setAuth` 하지 않는다. 더 새로운 토큰은 숫자 `iat` 가 세션 토큰의 숫자 `iat` 보다 큰 토큰이다. 낡은 세션 토큰으로 소켓 토큰을 되돌리지 않기 위해서다. 이때는 세션을 다시 읽는다. 그 밖의 경우(소켓 토큰이 없음, JWT 가 아님, `sub` 가 없음, `iat` 가 없음, `iat` 가 같거나 작음)에는 `setAuth` 한다.
    - 동기 확인이 실패하면(연결이 끊겼거나 토큰이 맞지 않으면) 250ms 뒤에 연결부터 다시 확인하고 세션을 다시 읽는다. 연결된 뒤의 시도는 3번(`MEMBER_REALTIME_MAX_ATTEMPTS`)까지다. 3번 안에 맞지 않으면 구독하지 않는다. 화면은 실시간 갱신 없이도 동작한다.
    - 연결 대기에는 상한이 있다. 구독을 시작한 뒤 90초(`MEMBER_REALTIME_CONNECT_WAIT_MS`) 안에 채널을 구독하지 못하면 구독을 멈춘다. 90초는 `connect()` 세 번(30초 간격)에 한 간격을 더한 값이다. 멈추면 기록 감시, `setAuth`·`accessToken` 감싸기, 확인 타이머를 모두 놓는다. 이 함수가 연결한 소켓에 채널이 하나도 없으면 그 소켓을 닫는다. 그 뒤에는 화면을 다시 마운트할 때까지 구독하지 않는다. 채널을 구독한 뒤에는 이 상한이 아무 일도 하지 않는다.
    - 구독은 시작부터 멈출 때까지 기록을 감시한다. 기록을 잃으면 다시 그리기를 기다리지 않고 기록을 바꾸는 호출 안에서 채널을 지운다(`removeChannel`). 시작할 때 이미 잃었으면 세션을 읽지 않고 연결도 하지 않는다. 채널을 만들기 전에 멈추면, 이 함수가 연결한 소켓에 채널이 하나도 없을 때 그 소켓을 닫는다. 세션을 읽는 사이 멈추면 세션 읽기의 답을 기다리지 않고 끝난다.
    - 참여한 뒤에도 SDK 는 소켓의 토큰을 스스로 바꾸고, 새 토큰을 참여한 채널마다 보낸다. 하트비트와 연결은 `setAuth()` 에서 `accessToken` 콜백(`getSession`)으로 새 토큰을 받는다. supabase-js 의 인증 이벤트 처리는 `setAuth(token)` 으로 새 토큰을 넘긴다.
    - 그래서 구독을 시작해 멈출 때까지 이 함수는 소켓의 `setAuth` 와 `accessToken` 콜백을 감싼다. 새 토큰의 회원(`sub`)이 기록과 다르면, SDK 가 그 토큰을 보내기 전에 기록을 지우고 세대를 올린다. 감시자가 그 호출 안에서 채널을 지운다. phoenix 의 나가기는 채널 상태를 동기로 `leaving` 으로 바꾼다. 그래서 SDK 는 그 채널에 새 토큰을 보내지 않고, 다시 참여하지도 않는다.
    - 회원이 없는 토큰(익명 키)은 다른 회원의 토큰으로 보지 않는다. 같은 회원의 새 토큰(갱신)은 그대로 보낸다. 마지막 회원 채널이 멈추면 감싼 함수를 원래대로 돌린다.
    - 두 구독은 행 필터도 건다. 문의 목록은 확인한 회원의 id(`user_id=eq.<회원 id>`)로, 문의 상세는 그 문의의 id 로 건다.
  - 그래서 동의한 회원도 프로필 재로드가 실패하면, 뒤의 프로필 로드가 성공할 때까지 위의 요청을 보내지 않는다.
- **FCM 등록**:
  - 프로필 로드가 한 번 실패하면 FCM 등록은 프로필이 다시 로드될 때까지 기다린다. 같은 페이지에서 뒤의 프로필 로드가 성공하면 그때 등록을 다시 시작한다. 그런 로드가 없으면 다음 페이지 로드에서 시작한다.
  - FCM 초기화는 시작할 때, 알림 권한 요청 직전, `getToken` 직전과 직후, `register-push-token` 호출 직전에 기록을 다시 본다.
  - FCM 등록 요청은 확인한 세션의 액세스 토큰을 `Authorization` 헤더에 고정한다(`openMemberRequest`). 확인 뒤에 다른 탭에서 계정이 바뀌어도 바뀐 계정으로 등록하지 않는다.
  - 회원이 바뀌거나 로그아웃해 초기화를 정리할 때도 신호를 중단한다.
  - Firebase SDK 의 `getToken` 은 시작한 뒤에는 취소할 수 없다. 그래서 `getToken` 호출 직전의 확인이 한계다. `getToken` 이 도는 동안 기록을 잃어도 그 호출은 멈추지 않는다. 그 뒤의 Picnic 등록(`register-push-token`)은 `getToken` 직후의 확인과 중단 신호가 막는다.
- **숏폼 광고 플레이어**(`app/(bare)/ads/shortform/player/page.tsx`): 이 화면은 프로필을 로드하지 않는다. 그래서 확인 기록이 없다. 이 화면은 광고를 발급받기 전에 동의 상태를 직접 읽는다. 보상 요청은 화면을 열 때의 미들웨어 판정(`ads` 는 회원 경로, 4절)과 발급 사용자 고정에 기댄다.
  - 화면을 열면 저장된 세션을 한 번 읽는다(`readBrowserIdentity`, 시간 제한 10초). 그 세션의 토큰으로 동의 상태를 읽는다(`createRequiredAgreementClient(browserAgreementTransport).readStatus`, 시간 제한 10초). 광고 발급 함수(`ad-shortform-issue`)는 동의를 확인하지 않기 때문이다.
  - 같은 사용자의 동의가 완료(`isAgreementComplete`)이면 같은 토큰으로 광고 발급 요청을 보낸다. 화면은 그 세션의 사용자를 발급 사용자로 기억한다. 그 사이에 다른 탭이 세션을 바꿔도 발급 요청은 동의를 확인한 토큰으로 나간다.
  - 동의가 완료가 아니거나 상태 조회가 권한 거절(`42501`)이면 동의 화면으로 보낸다(`redirectToRequiredAgreement()`). 발급 요청은 보내지 않는다.
  - 세션이 없거나, 세션을 읽지 못했거나, 그 밖의 이유로 상태를 읽지 못하면 광고를 보여 주지 않는다. 발급 요청은 보내지 않는다.
  - 시청 완료 보상(`callback-ad-shortform-view`), 복귀 보상(`callback-ad-shortform-more`), 더보기의 주문 연결 클릭(`issue_kpop_campaign_click` RPC)은 세션의 사용자가 발급 사용자와 같을 때만 보낸다. 세션이 없거나 사용자가 다르면 보내지 않는다.
  - 화면은 세션을 읽고 비교한 뒤 `await` 없이 바로 보낸다. 세 요청은 supabase-js 를 거치지 않는 `fetch` 라서 그 안에서 세션을 다시 기다리지 않는다.
  - 한계: 이 화면의 동의 확인은 브라우저의 동작이다. 서버의 거절이 아니다. 동의 상태는 화면을 열 때 발급 전에 한 번만 읽는다. 보상 요청과 주문 연결 클릭 앞에서는 다시 읽지 않는다.
  - 서버(picnic-supabase)는 세 요청을 이미 호출자 토큰의 사용자에 묶는다. 다른 사용자의 노출로 청구하면 거절한다.
    - `ad-shortform-issue` 는 토큰의 사용자가 없으면 401 로 답한다. 노출의 `ad_impressions.user_id` 와 서명한 토큰의 `user_id` 를 그 사용자로 남긴다.
    - `callback-ad-shortform-view`·`callback-ad-shortform-more` 는 토큰의 사용자가 없으면 401 로 답한다. 서명한 토큰의 `user_id` 가 호출자와 다르면 403 `SHORTFORM_USER_MISMATCH` 로 답한다. 정산과 조회는 호출자의 id 로 한다.
    - `issue_kpop_campaign_click` 은 `authenticated` 만 실행할 수 있다(마이그레이션 `20261126100004_kpop_fandom_measurement.sql`). `auth.uid()` 가 없으면 권한 오류다. 노출의 `user_id` 가 `auth.uid()` 가 아니면 `null` 을 돌려주고 클릭 토큰을 만들지 않는다.
    - 그래서 화면의 발급 사용자 고정은 서버가 403 이나 `null` 로 거절할 요청을 보내지 않게 하는 보강이다. 이 고정은 동의를 판정하지 않는다.
- **그 밖의 동작**:
  - 투표 상세 화면은 프로필이 로드된 뒤의 폴링부터 본인 투표 기록을 읽는다. 그 전에는 공개 집계만 갱신한다.
  - 개발 환경(`NODE_ENV=development`)의 대체 프로필은 `/api/user/profile` 이 403·404 로 답했을 때와 동의 판정으로 거절했을 때(`REQUIRED_AGREEMENT_UNAVAILABLE`, `UNAUTHORIZED`) 만들지 않는다(`lib/supabase/auth-store-profile.ts`). 그 밖의 실패(코드 없는 401, 500, 네트워크 오류 등)에서는 대체 프로필을 만든다. 운영 환경에서는 대체 프로필을 만들지 않는다.
  - 프로필 응답을 기다리는 사이 저장소의 사용자가 이 로드의 사용자가 아니게 되면(다른 사용자로 바뀌었거나 로그아웃했으면) 그 응답을 버린다. 세션 세대가 바뀌었을 때도 버린다(위의 "세션 세대"). 확인 기록을 남기지 않고, 프로필을 저장하지 않는다. 탈퇴 계정 처리(로그아웃, `?error=withdrawn` 로그인 화면 이동)도 하지 않는다. 개발 환경의 대체 프로필도 만들지 않는다. 로드 결과는 `null` 이다(`lib/supabase/auth-store-profile.ts`).
  - 헤더의 읽지 않은 알림 수 조회(`hooks/useUnreadNotificationCount.ts`)는 브라우저가 Supabase 의 `user_notifications` 를 직접 읽고, 탭이 보이는 동안 30초마다 반복한다. 헤더는 관리자 프로필(`is_admin` 또는 `is_super_admin`)이고 위의 두 조건(같은 id, 확인 기록)을 모두 갖췄을 때만 이 조회를 시작한다. 개발 환경의 대체 프로필은 `is_admin: true` 이지만 확인 기록이 없어서 이 조회를 시작하지 않는다.
  - 기기 언어 저장은 `locale` 쿠키가 없는 첫 방문에만 시도한다. 저장소에 그 사용자의 프로필이 아직 없으면 저장소의 프로필 로드를 기다린다(진행 중인 로드를 다시 쓴다). 그 뒤에도 프로필과 확인 기록이 그 사용자가 아니면 저장을 건너뛴다. 쿠키는 이미 생겨서 다시 시도하지 않는다. 회원이 언어를 바꿀 때의 저장은 그 시점에 프로필이 로드돼 있을 때만 한다.
- 문의 상태 변경 구독은 90초(`MEMBER_REALTIME_CONNECT_WAIT_MS`) 안에 채널을 구독하지 못하면 멈춘다. 그 뒤에는 화면을 다시 마운트할 때까지 실시간 갱신이 없다. 화면은 실시간 갱신 없이도 동작한다.
- 언어 저장 두 곳은 회원 요청을 열기 전에 `supabase.auth.getUser()` 를 기다린다. 이 대기에는 상한이 없다. 이 변경 전부터 있던 동작이다. 이 대기가 끝나지 않으면 회원이 언어를 바꿀 때의 번역 로드와 이동이 멈춘다(`hooks/useLocaleRouter.ts`). 첫 방문의 기기 언어 결정도 끝나지 않는다(`components/providers/LanguageSyncProvider.tsx`). 두 곳 모두 쿠키는 그 전에 바꾼다.
  - 첫 방문의 기기 언어 저장은 그 뒤에 저장소의 프로필 로드(`/api/user/profile` 요청)도 기다린다. 이 코드는 이 대기에도 상한을 두지 않는다. 이 대기가 끝나지 않으면 기기 언어 결정이 끝나지 않는다. 화면은 그대로 그려진다. 언어 준비 신호(`replaySignals.setLanguageReady`)만 켜지지 않는다.
- 본인 탈퇴 뒤의 로컬 세션 정리(`clearSessionIfCurrent`, 6절)는 쿠키 읽기, 비교, 삭제를 한 번의 동기 처리로 한다. 그러나 브라우저는 쿠키 읽기와 쓰기를 다른 탭의 HTTP 응답이 싣는 `Set-Cookie` 에 대해 원자적으로 만들 수 없다.
  - 다른 탭의 로그인이 그 읽기와 쓰기 사이에 끝나면, 이 브라우저에 저장된 그 계정의 쿠키가 지워진다. 그 계정은 다시 로그인해야 한다. 서버 세션은 폐기되지 않는다. 자료가 보이거나 바뀌지도 않는다.
  - 삭제를 남기는 이유: 지우지 않으면 탈퇴한 계정의 쿠키가 남는다. 인증 저장소는 시작할 때 네트워크 확인 없이 쿠키의 토큰을 믿는다(`lib/supabase/auth-store-auth.ts`). 로그인 화면은 로그인한 방문자를 다른 화면으로 보낸다(`components/client/auth/login/LoginScreen.tsx`). 그래서 액세스 토큰이 만료될 때까지 브라우저는 탈퇴한 계정을 로그인 상태로 보여 준다.
  - 서버에서 지우면(응답의 `Set-Cookie`) 이 구간이 더 넓다. 그래서 본인 탈퇴 경로는 쿠키를 지우지 않는다. 미들웨어도 세션 갱신이나 확인에 실패했을 때 쿠키를 지우지 않는다(`user_profiles.deleted_at` 이 있는 계정의 세션은 이 변경 전부터 미들웨어가 지운다).
- 동의 화면은 이메일도, 보이는 글자가 있는 `user_metadata` 의 이름도 없는 계정을 로그인 제공자와 사용자 id 의 앞 8자로 밝힌다(예: `Apple · 1a2b3c4d`, 6절). 제공자가 고정 표에 없으면 `ID` 와 id 앞 8자로 밝힌다. 계정 줄과 탈퇴 확인 단계의 대상 계정 줄에 이 값이 보인다. 회원은 이 id 조각을 자기 계정으로 알아보지 못할 수 있다.
- 로그인한 화면 요청마다 상태 RPC 가 한 번 더 나간다. 면제 경로와 화면이 아닌 경로는 제외한다.
- 미들웨어의 탈퇴 확인 조회(`user_profiles.deleted_at`)에는 시간 제한이 없다. 이 변경 전부터 있던 동작이다. postgrest-js 는 네트워크 오류와 503·520 응답에 GET 을 다시 보낸다(대기 1·2·4초). 그 동안 화면 응답이 늦어질 수 있다.
- 본인 탈퇴는 `delete-user` Edge Function(picnic-supabase)의 토큰 검증에 의존한다. `delete-user` 는 사용자 토큰을 프로젝트의 대칭 JWT 비밀 값(HS256)으로 검증한다. 2026-12-08 운영 로그에서 사용자 토큰은 모두 HS256 이었다. 프로젝트가 비대칭 서명 키(ES256 등)로 바꾸면 `delete-user` 가 사용자 토큰을 거절한다. 그러면 웹과 앱의 본인 탈퇴가 실패한다. 서명 키를 바꾸기 전에 `delete-user` 의 검증 방식을 먼저 바꾼다.

## 9. 되돌리기

- 이 변경은 웹 코드만 바꾼다. DB 변경은 없다.
- 배포를 이전 버전으로 되돌리면 이전 동작이 돌아온다.
- 이미 저장된 동의는 서버에 그대로 남는다.
