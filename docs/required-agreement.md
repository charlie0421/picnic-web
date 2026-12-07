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

## 6. 동의 화면과 본인 탈퇴

동의 화면: `/{lang}/required-agreement` (`components/client/auth/required-agreement/*`). 서버에서 세션을 읽지 않는 정적 셸이고, 상태는 브라우저가 사용자 토큰으로 읽는다.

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
- 브라우저가 Supabase 로 회원 본인 자료를 직접 읽거나 쓰는 동작은 회원 프로필(`/api/user/profile` 200)이 로드됐을 때만 한다. FCM 토큰 등록, 프로필 언어 저장, 투표 상세 화면의 본인 투표 기록(`vote_pick`) 조회, 헤더의 읽지 않은 알림 수(`user_notifications`) 조회가 여기에 든다.
  - 프로필 로드가 한 번 실패하면 FCM 등록은 프로필이 다시 로드될 때까지 기다린다. 같은 페이지에서 뒤의 프로필 로드가 성공하면 그때 등록을 다시 시작한다. 그런 로드가 없으면 다음 페이지 로드에서 시작한다.
  - FCM 등록 요청은 확인한 세션의 액세스 토큰을 `Authorization` 헤더에 고정한다. 확인 뒤에 다른 탭에서 계정이 바뀌어도 바뀐 계정으로 등록하지 않는다.
  - 투표 상세 화면은 프로필이 로드된 뒤의 폴링부터 본인 투표 기록을 읽는다. 그 전에는 공개 집계만 갱신한다.
  - 개발 환경(`NODE_ENV=development`)의 대체 프로필은 `/api/user/profile` 이 동의 판정으로 거절했을 때(`REQUIRED_AGREEMENT_UNAVAILABLE`, `UNAUTHORIZED`) 만들지 않는다(`lib/supabase/auth-store-profile.ts`). 그 밖의 실패(코드 없는 401, 500, 네트워크 오류 등)에서는 대체 프로필을 만든다. 운영 환경에서는 대체 프로필을 만들지 않는다.
  - 프로필이 로드됐다는 판정에는 두 조건이 모두 필요하다. 저장소의 프로필 id 가 사용자와 같아야 한다. 그리고 그 사용자에 대해 `/api/user/profile` 이 성공했다는 확인 기록이 있어야 한다(`lib/supabase/auth-store-profile-confirmation.ts`). 기록은 성공 응답(같은 사용자, 탈퇴하지 않은 계정)에서만 남는다. 로드가 실패하거나, 로그아웃하거나, 사용자나 프로필이 바뀌면 기록을 지운다. 그래서 개발 환경의 대체 프로필은 같은 id 라도 증거가 아니다. 이 판정을 쓰는 곳은 다음 다섯이다.
    - `hasLoadedMemberProfile`(`lib/required-agreement/handle-required-agreement.ts`)을 쓰는 곳: 투표 상세 화면의 본인 투표 기록 조회(`components/client/vote/detail/useVotePolling.ts`), 회원이 언어를 바꿀 때의 저장(`hooks/useLocaleRouter.ts`).
    - 확인 기록을 구독하는 곳(`hooks/useConfirmedProfileUserId.ts` 의 `useConfirmedProfileUserId`): FCM 등록(`components/layouts/FirebaseMessagingInitializer.tsx`), 헤더의 읽지 않은 알림 수 조회(`components/layouts/Header.tsx`). 프로필 재로드가 실패하면 저장소 상태는 그대로이고 기록만 지워진다. 이때도 두 곳은 기록의 변화를 받아 다시 그린다.
      - 다시 그리기는 기록이 지워진 뒤에 온다. 그래서 요청 시점에도 `getConfirmedProfileUserId()` 를 직접 비교한다. 알림 수 조회(`hooks/useUnreadNotificationCount.ts`)는 요청마다 직전에 비교한다. 기록이 지워진 뒤에 도착한 답은 버린다. FCM 등록은 시작할 때, 알림 권한 요청 직전, `register-push-token` 호출 직전에 비교한다.
      - 그래서 동의한 회원도 프로필 재로드가 실패하면, 뒤의 프로필 로드가 성공할 때까지 FCM 등록과 알림 수 조회를 하지 않는다.
    - `getConfirmedProfileUserId()` 를 직접 비교하는 곳: 첫 방문의 기기 언어 저장(`components/providers/LanguageSyncProvider.tsx`).
  - 프로필 응답을 기다리는 사이 저장소의 사용자가 이 로드의 사용자가 아니게 되면(다른 사용자로 바뀌었거나 로그아웃했으면) 그 응답을 버린다. 확인 기록을 남기지 않고, 프로필을 저장하지 않는다. 탈퇴 계정 처리(로그아웃, `?error=withdrawn` 로그인 화면 이동)도 하지 않는다. 개발 환경의 대체 프로필도 만들지 않는다. 로드 결과는 `null` 이다(`lib/supabase/auth-store-profile.ts`).
  - 헤더의 읽지 않은 알림 수 조회(`hooks/useUnreadNotificationCount.ts`)는 브라우저가 Supabase 의 `user_notifications` 를 직접 읽고, 탭이 보이는 동안 30초마다 반복한다. 헤더는 관리자 프로필(`is_admin` 또는 `is_super_admin`)이고 위의 두 조건(같은 id, 확인 기록)을 모두 갖췄을 때만 이 조회를 시작한다. 개발 환경의 대체 프로필은 `is_admin: true` 이지만 확인 기록이 없어서 이 조회를 시작하지 않는다.
  - 기기 언어 저장은 `locale` 쿠키가 없는 첫 방문에만 시도한다. 그때 프로필이 없으면 저장을 건너뛰고, 쿠키가 이미 생겨 다시 시도하지 않는다. 회원이 언어를 바꿀 때의 저장은 그 시점에 프로필이 로드돼 있을 때만 한다.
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
