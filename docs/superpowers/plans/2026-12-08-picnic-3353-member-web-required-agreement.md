# PICNIC-3353 회원 웹 필수 약관 동의 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 로그인한 회원이 이용약관과 개인정보 처리방침에 모두 동의하기 전에는 회원 웹(picnic-web)의 회원 기능을 쓸 수 없게 한다.

**Architecture:** 미들웨어가 로그인한 요청의 동의 상태를 서버 RPC 로 읽고, 동의하지 않은 회원의 화면 요청을 동의 화면으로 보낸다. 회원 API 는 같은 판정 함수를 직접 부르고 `403 REQUIRED_AGREEMENT` 로 답한다. 동의 화면은 브라우저에서 사용자 세션 토큰으로 제출 RPC 를 부르고, 독립 재조회로 저장을 확인한 뒤 원래 화면으로 돌아간다.

**Tech Stack:** Next.js 15 App Router, `@supabase/ssr` 0.12, `@supabase/supabase-js` 2.112, Vitest(jsdom / node), TypeScript, 12개 언어 평면 JSON.

**Spec:** picnic-supabase 저장소 `docs/superpowers/specs/2026-12-04-picnic-3353-required-agreement.html` (회원 웹 절). 참조 구현: picnic-admin `lib/required-agreement/*`, `app/api/account/self-delete/route.ts`, `app/required-agreement/page.tsx` (main `7a5c27d6`).

## Global Constraints

- 서버 계약은 고정이다. 이 저장소에서 바꾸지 않는다.
  - `get_required_agreement_status()` 와 `submit_required_agreement(p_terms_accepted boolean, p_privacy_accepted boolean)` 는 `{ user_id, agreed, terms, privacy }` 를 돌려준다. `terms`·`privacy` 는 ISO 시각 또는 `null` 이다.
  - 오류: `42501`(인증 필요 또는 비활성 계정), `22023`(동의 값 누락), `40001`(재시도), `PGRST202`(RPC 없음), `PGRST301`·`PGRST302`·`PGRST303`·`28000`(JWT 거절).
  - 두 RPC 의 EXECUTE 는 `authenticated` 에만 있다. 조회와 제출은 사용자 세션 클라이언트로만 한다. `service_role` 로 부르지 않는다.
- 동의를 자동으로 만들지 않는다. 체크박스 두 개의 기본값은 해제다. 두 값이 모두 `true` 일 때만 제출한다.
- 동의 뒤에 투표·결제 같은 쓰기 요청을 자동으로 다시 보내지 않는다. 사용자가 직접 다시 실행한다.
- 응답 계약: `401 UNAUTHORIZED`, `403 REQUIRED_AGREEMENT`, `403 ACCOUNT_INACTIVE`, `503 REQUIRED_AGREEMENT_UNAVAILABLE`(`Retry-After: 5`, `retryable: true`). 모두 `Cache-Control: no-store` 이다. 본문은 `{ success: false, error, code }` 다.
- API 와 서버 액션은 JSON 으로 답한다. 리디렉션으로 답하지 않는다.
- 결제 정산 구간(PortOne webhook·verify·lookup·status·callback·hosted confirm, PayPal capture, Toss result)은 막지 않는다. 결제 시작 구간만 막는다.
- 본인 권리 경로(`/api/auth/*`, 약관·개인정보 화면, 로그인, 본인 탈퇴)는 동의 전에도 열려 있다.
- 미들웨어의 기존 분기(차트 호스트, 언어 리디렉션, 인앱 브라우저, OAuth `?code` 통과, 탈퇴 회원 차단)의 동작을 바꾸지 않는다. 미들웨어는 `next/headers` 를 임포트하지 않는다.
- 12개 언어 파일(`public/locales/{en,ko,zh-cn,zh-tw,ja,id,es,bn,tl,th,vi,my}.json`)의 키 집합은 같아야 한다.
- 새 `page.tsx` 는 `scripts/rendering-modes.js` 에 항목이 있어야 한다.
- 로그와 응답에 DB 원문 오류, 토큰, 이메일을 넣지 않는다. 오류 코드만 남긴다.
- 테스트는 운영 Supabase 를 부르지 않는다. 기존 방식(`@/lib/supabase/server` 모의, `__tests__/helpers/auth-session-fixture.ts`)을 쓴다.
- 작업자는 커밋하지 않는다. `git add`·`git stash`·`git checkout` 도 하지 않는다. 조정자가 검증 뒤 커밋한다.
- 작업자는 자기 작업의 파일만 고친다. 다른 작업의 파일을 바꿔야 하면 바꾸지 않고 보고한다.

## 결정 사항

| ID | 결정 | 이유 |
|---|---|---|
| D1 | 동의하지 않은 로그인 회원의 화면 요청은 면제 경로를 뺀 모든 화면에서 동의 화면으로 보낸다. | 명세는 OAuth 복귀·저장된 세션·보호 화면 직접 진입 모두에서 상태를 확인하라고 한다. 앱·관리자 콘솔과 동작이 같다. |
| D2 | 면제 경로: `/required-agreement`, `/terms/**`, `/privacy`, `/login/**`, `/review-login`, `/auth/**`, `/open-in-browser`. 언어 접두어가 있든 없든 같다. | 약관을 읽고, 로그인·로그아웃하고, 동의하는 경로다. |
| D3 | 상태 조회가 실패하면(`unavailable`·`session-expired`) 회원 화면(`/mypage/**`, `/ads/**`)은 동의 화면으로 보내고 `reason=unavailable` 을 붙인다. 공개 화면은 통과시킨다. 미들웨어는 두 상태를 같게 다룬다(GET·HEAD 가 아닌 요청은 `503`). 회원 API 의 판정(`agreementGateResponse`)은 `unavailable` 에 `503`, `session-expired` 에 `401 UNAUTHORIZED` 로 답한다(T1 계약, 관리자 콘솔과 같다). | 회원 화면은 서버가 회원 정보를 읽어 응답에 싣는다. 공개 화면의 회원 정보는 API 로만 온다. |
| D4 | `reason` 이 붙어 도착한 동의 화면은 상태가 `agreed` 여도 자동으로 돌아가지 않고 `계속하기` 버튼을 보여 준다. | 미들웨어만 실패하는 동안 자동 왕복이 반복되는 것을 막는다. |
| D5 | 비활성 계정(`42501`)은 동의 화면으로 보내고 `reason=inactive` 를 붙인다. 화면은 로그아웃만 제공한다. | 비활성 계정은 동의를 제출할 수 없다. |
| D6 | 회원 API 판정은 인증과 탈퇴 확인 바로 뒤, 업무 조회·쓰기·외부 호출 앞에 둔다. | 동의 전에는 부수 효과가 없어야 한다. |
| D7 | `/api/user/profile` 전체를 막는다. | 동의 전에 프로필을 응답에 싣지 않는다. `AuthStore` 는 이미 403 을 `null` 프로필로 처리한다. |
| D8 | QnA(`/api/qna/messages`, `createQnaThreadAction`)는 회원 기능으로 막는다. | 문의는 개인정보를 쓰는 회원 기능이다. 동의하지 않는 회원에게는 탈퇴 경로가 있다. |
| D9 | 웹에 본인 탈퇴 경로를 새로 만든다. 기존 `delete-user` Edge Function 을 사용자 본인 토큰으로 부른다. 확인은 안내 문구 확인 체크박스와 탈퇴 버튼의 두 단계다. | 명세는 동의하지 않는 회원에게 탈퇴 경로를 주라고 한다. 웹에는 탈퇴 기능이 없다. 12개 언어에서 문구 입력 확인은 쓰기 어렵다. |
| D10 | 결제 심사 계정(`reviewLoginEmail()`)은 웹에서 본인 탈퇴할 수 없다. | 외부 심사자가 공유하는 계정이다. |
| D11 | 로그인 화면의 "가입 시 … 동의하는 것으로 간주합니다" 문구를 "로그인 후 … 동의해야 서비스를 이용할 수 있습니다" 로 바꾼다. | 간주 동의 문구는 명시 동의 절차와 맞지 않는다. |
| D12 | 동의 전에는 웹이 FCM 토큰 등록(`register-push-token`)과 프로필 언어 쓰기(`user_profiles.update({ language })`)를 시작하지 않는다. 조건은 프로필이 로드됐는지다. | `/api/user/profile` 이 200 이면 동의한 회원이다. |
| D13 | 동의 화면의 로그아웃은 기존 `useLogout` 을 쓴다. | 사이트의 다른 로그아웃과 같은 경로를 쓴다. |

## 파일 구조

| 파일 | 책임 | 작업 |
|---|---|---|
| `lib/required-agreement/contract.ts` | RPC 이름, 상태 해석, 경로 분류, 복귀 경로 검증. 서버 전용 임포트 없음 | T1 |
| `lib/required-agreement/postgrest-auth.ts` | PostgREST 오류 분류 | T1 |
| `lib/required-agreement/server.ts` | 서버 판정과 응답 | T1 |
| `lib/required-agreement/client.ts` | 브라우저 조회·제출(재조회 확인) | T1 |
| `types/supabase.ts` | 두 RPC 의 `Functions` 항목 | T1 |
| `lib/required-agreement/route-inventory.ts` | `app/api/**/route.ts` 와 서버 액션의 분류표 | T2 |
| 회원 API 11곳 | `requireAgreementForUser` 호출 | T2 |
| `lib/required-agreement/page-gate.ts`, `middleware.ts` | 화면 판정 | T3 |
| `app/api/account/self-delete/route.ts` | 본인 탈퇴 | T4 |
| `app/[lang]/(auth)/required-agreement/page.tsx`, `components/client/auth/required-agreement/*`, `lib/required-agreement/browser-*.ts` | 동의 화면 | T5 |
| `public/locales/*.json`, `scripts/rendering-modes.js` | 문구, 렌더링 방식 | T5 |
| `lib/required-agreement/handle-required-agreement.ts` 와 호출부 | 브라우저의 403 처리, 부수 효과 억제 | T6 |
| `docs/required-agreement.md` | 운영 문서 | T7 |

실행 순서: T1 → (T2 → T3 → T4) 와 (T5 → T6) 를 나란히 → T7 → T8. 두 줄은 파일이 겹치지 않는다.

## Review Focus

1. 동의 화면을 연 동안 다른 탭에서 계정을 바꾸거나 로그아웃한다. 화면은 이전 계정의 토큰으로 제출하지 않고, 현재 계정의 상태를 다시 확인한다. (T5)
2. 제출 응답이 오지 않는다. 화면은 저장됐다고도, 실패했다고도 단정하지 않고 상태를 다시 읽는다. 재조회가 동의 완료이면 진행한다. (T1, T5)
3. 상태 RPC 가 잠시 실패한다. 동의한 회원의 공개 화면은 열리고, 회원 API 는 재시도 가능한 503 이며, 화면이 자동으로 왕복하지 않는다. (T3, T5)
4. `returnTo` 가 조작됐다(`//evil.example`, `/\evil`, `/%2F%2Fevil.example`, 동의 화면 자기 참조, `/api/…`). 같은 사이트의 기본 화면으로 간다. (T1)
5. 동의하지 않은 회원이 열려 있던 화면에서 투표한다. 서버는 투표를 실행하지 않고 403 으로 답한다. 화면은 동의 화면으로 가고, 투표를 다시 보내지 않는다. (T2, T6)

---

### Task 1: 계약·분류기·서버 판정·브라우저 클라이언트

**Files:**
- Create: `lib/required-agreement/contract.ts`, `lib/required-agreement/postgrest-auth.ts`, `lib/required-agreement/server.ts`, `lib/required-agreement/client.ts`
- Modify: `types/supabase.ts` (`Database['public']['Functions']` 에 두 항목. 생성기 출력의 알파벳 순서 위치에 넣는다)
- Test: `__tests__/lib/required-agreement/{contract,postgrest-auth,server,client}.test.ts`

**Interfaces:**
- Consumes: 없음. picnic-admin 의 같은 이름 파일을 옮긴다. 관리자 역할(`is_request_admin`)·콘솔 경로·한국어 고정 문구는 옮기지 않는다.
- Produces:

```ts
// contract.ts
export const REQUIRED_AGREEMENT_STATUS_RPC = 'get_required_agreement_status';
export const REQUIRED_AGREEMENT_SUBMIT_RPC = 'submit_required_agreement';
export const REQUIRED_AGREEMENT_SEGMENT = 'required-agreement';
export const SELF_DELETE_API_PATH = '/api/account/self-delete';
export const SELF_DELETE_CONFIRMATION = 'DELETE_MY_ACCOUNT';
export type AgreementRedirectReason = 'unavailable' | 'inactive';
export interface RequiredAgreementState { userId: string; agreed: boolean; terms: string | null; privacy: string | null }
export class AgreementContractError extends Error { readonly reason: string }
export function parseAgreementState(data: unknown): RequiredAgreementState;
export function isAgreementComplete(state: RequiredAgreementState, userId: string): boolean;
export function sameAgreementState(a: RequiredAgreementState, b: RequiredAgreementState): boolean;
/** 첫 세그먼트가 지원 언어이면 그 언어, 아니면 null. */
export function localeOfPath(pathname: string): string | null;
export type AgreementPathKind = 'exempt' | 'member' | 'public';
/** 언어 접두어를 뗀 경로로 분류한다(D2, D3). 세그먼트 경계로 비교한다. */
export function agreementPathKind(pathname: string): AgreementPathKind;
/** 기본값은 `/${lang}`. 외부 URL·`//`·백슬래시·제어 문자·2048자 초과·`/api`·`/_next`·면제 경로는 기본값. */
export function safeReturnPath(raw: string | null | undefined, lang: string): string;
/** `/${lang}/required-agreement` + `returnTo`(기본값이면 생략) + `reason`. */
export function agreementPagePath(lang: string, returnTo?: string | null, reason?: AgreementRedirectReason): string;
export function decodeJwtClaims(token: unknown): Record<string, unknown> | null;

// postgrest-auth.ts
export const SESSION_JWT_ERROR_CODES: ReadonlySet<string>; // PGRST301, PGRST302, PGRST303, 28000
export const PERMISSION_DENIED_CODE = '42501';
export function postgrestErrorCode(error: unknown): string;
export function isSessionJwtError(error: unknown): boolean;

// server.ts
export type AgreementGate = 'agreed' | 'required' | 'unavailable' | 'session-expired' | 'forbidden';
type RpcCapable = { rpc: (name: string, ...args: any[]) => PromiseLike<{ data: unknown; error: unknown }> };
export function readAgreementGate(supabase: RpcCapable, userId: string): Promise<AgreementGate>;
/** agreed → null. required → 403 REQUIRED_AGREEMENT. forbidden → 403 ACCOUNT_INACTIVE.
 *  session-expired → 401 UNAUTHORIZED. unavailable → 503 REQUIRED_AGREEMENT_UNAVAILABLE. */
export function agreementGateResponse(gate: AgreementGate): NextResponse | null;
export function requireAgreementForUser(supabase: RpcCapable, userId: string): Promise<NextResponse | null>;

// client.ts
export interface AgreementRpcTransport { rpc(name: string, params: Record<string, unknown>, accessToken: string): PromiseLike<{ data: unknown; error: unknown }> }
export interface AgreementIdentity { key: string; userId: string; accessToken: string } // key = `${userId}:${session_id}`
export type RequiredAgreementErrorKind = 'SESSION' | 'SESSION_CHANGED' | 'FORBIDDEN' | 'INVALID' | 'NOT_INSTALLED' | 'CONTRACT' | 'MISMATCH' | 'UNAVAILABLE' | 'OUTCOME_UNKNOWN';
export class RequiredAgreementError extends Error { readonly kind: RequiredAgreementErrorKind; get retryable(): boolean }
export interface AgreementChoice { termsAccepted: boolean; privacyAccepted: boolean }
export function createRequiredAgreementClient(transport: AgreementRpcTransport): {
  readStatus(identity: AgreementIdentity): Promise<RequiredAgreementState>;
  submit(identity: AgreementIdentity, choice: AgreementChoice, options?: { isCurrent?: () => boolean }): Promise<RequiredAgreementState>;
};
export function requiredAgreementErrorKind(error: unknown): RequiredAgreementErrorKind;
```

- [ ] **Step 1: 실패하는 테스트를 쓴다.** 다음을 단언한다.
  - `parseAgreementState`: 배열·`null`·`user_id` 없음·`agreed` 가 boolean 아님·`terms` 키 없음·ISO 가 아닌 시각은 `AgreementContractError`.
  - `isAgreementComplete`: 다른 사용자, `terms` 만 있음, `agreed: false` 는 `false`.
  - `agreementPathKind`: `/ko/required-agreement`·`/ko/terms/star-candy-refunds`·`/ko/privacy`·`/ko/login/error`·`/ko/review-login`·`/auth/callback`·`/open-in-browser` → `exempt`. `/ko/mypage/vote-history`·`/mypage`·`/ads/shortform/player` → `member`. `/ko`·`/ko/vote/12`·`/ko/termsx`·`/ko/loginx` → `public`.
  - `safeReturnPath(x, 'ko')`: `//evil.example`, `https://evil.example`, `/\\evil`, `/%2F%2Fevil.example`, `/ko/login`, `/ko/required-agreement?returnTo=/ko/mypage`, `/api/user/wallet`, 제어 문자 포함, 2049자 → `/ko`. `/ko/vote/12?tab=a#x` 는 그대로.
  - `agreementPagePath('ko', '/ko/vote/12?tab=a')` → `/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da`. `agreementPagePath('ko', '/ko', 'unavailable')` → `/ko/required-agreement?reason=unavailable`.
  - `readAgreementGate`: `PGRST301`·`PGRST302`·`PGRST303`·`28000` → `session-expired`. `42501` → `forbidden`. `PGRST202`·`40001`·알 수 없는 코드·예외·형식 오류·다른 `user_id` → `unavailable`. `terms` 만 있는 상태 → `required`. 완료 상태 → `agreed`.
  - `agreementGateResponse`: 상태 코드, `code`, `Cache-Control: no-store`, 503 의 `Retry-After: 5` 와 `retryable: true`.
  - `submit`: 두 값 중 하나라도 `true` 가 아니면 `INVALID` 이고 RPC 를 부르지 않는다. 응답의 `user_id` 가 다르면 `SESSION_CHANGED`. `isCurrent()` 가 `false` 이면 `SESSION_CHANGED` 이고 재조회하지 않는다. 제출 RPC 가 예외를 던지면 `OUTCOME_UNKNOWN`. 재조회가 실패하거나 제출 응답과 다르면 `MISMATCH`. `22023` → `INVALID`. `PGRST202` → `NOT_INSTALLED`.
- [ ] **Step 2: `npx vitest run __tests__/lib/required-agreement` 를 실행한다.** 모듈이 없어서 실패해야 한다.
- [ ] **Step 3: 네 파일을 구현하고 `types/supabase.ts` 에 두 항목을 넣는다.** `get_required_agreement_status: { Args: never; Returns: Json }`, `submit_required_agreement: { Args: { p_privacy_accepted: boolean; p_terms_accepted: boolean }; Returns: Json }`.
- [ ] **Step 4: 같은 명령과 `npx tsc --noEmit` 를 실행한다.** 둘 다 통과해야 한다.

### Task 2: 회원 API 판정과 경로 분류표

**Files:**
- Create: `lib/required-agreement/route-inventory.ts`, `__tests__/required-agreement/route-inventory.test.ts`, `__tests__/api/required-agreement-gates.test.ts`
- Modify: `app/api/vote/submit/route.ts`, `app/api/user/wallet/route.ts`, `app/api/user/wallet/expiring-bonus/route.ts`, `app/api/user/profile/route.ts`, `app/api/payment/orders/route.ts`, `lib/payment/portone-hosted/order-entry.ts`, `app/api/payment/paypal/create-order/route.ts`, `lib/payment/portone-hosted/review-window.ts`, `app/api/storage/signed-url/route.ts`, `app/api/uploads/presign/route.ts`, `app/api/qna/messages/route.ts`, `app/actions/qna.ts`

**Interfaces:**
- Consumes: `requireAgreementForUser(supabase, userId)` (T1).
- Produces:

```ts
// route-inventory.ts
export type RouteKind = 'MEMBER' | 'SETTLEMENT' | 'SELF_RIGHTS' | 'PUBLIC' | 'INTERNAL';
export interface RouteEntry { kind: RouteKind; reason: string; gateIn?: string } // gateIn: 판정이 다른 파일에 있을 때 그 파일
export const ROUTE_INVENTORY: Readonly<Record<string, RouteEntry>>; // 키: 저장소 기준 경로
```

분류 규칙: 로그인한 회원의 정보를 읽거나 쓰는 경로는 `MEMBER` 다. 결제 정산을 끝내는 경로는 `SETTLEMENT` 다. 로그인·로그아웃·탈퇴는 `SELF_RIGHTS` 다. 세션 없이 답하는 경로는 `PUBLIC` 이다. 비밀 값으로 인증하는 서버 간 경로는 `INTERNAL` 이다. `app/api/account/self-delete/route.ts` 는 T4 가 만들고 `SELF_RIGHTS` 로 등록한다.

- [ ] **Step 1: 분류표 테스트를 쓴다.** `app/api/**/route.ts` 를 파일 시스템에서 나열한다. 모든 파일에 항목이 있어야 하고, 없는 파일을 가리키는 항목이 없어야 한다. `MEMBER` 항목의 소스(또는 `gateIn` 파일)에는 `requireAgreementForUser(` 가 있어야 한다. `SETTLEMENT`·`SELF_RIGHTS`·`PUBLIC`·`INTERNAL` 항목의 소스에는 없어야 한다.
- [ ] **Step 2: 판정 테스트를 쓴다.** `MEMBER` 경로마다 세 경우를 단언한다. 상태가 `required` 이면 403·`code: 'REQUIRED_AGREEMENT'` 이고, 업무 호출(`functions.invoke`, 상태 RPC 가 아닌 `rpc`, `from(...)` 쓰기, 결제사 호출, 스토리지 서명)이 0번이다. 상태가 `unavailable` 이면 503 과 `Retry-After: 5` 다. 상태가 `agreed` 이면 기존 테스트의 결과와 같다. 인증 실패(401)와 탈퇴 회원(403)은 상태 RPC 를 부르기 전에 끝난다.
- [ ] **Step 3: 두 테스트를 실행해 실패를 확인한다.**
- [ ] **Step 4: 분류표를 채우고 각 경로에 판정을 넣는다(D6).** 서버 액션(`review-window.ts`, `app/actions/qna.ts`)은 그 액션의 기존 실패 반환 형식에 `code: 'REQUIRED_AGREEMENT'` 를 실어 돌려준다. 리디렉션하지 않는다.
- [ ] **Step 5: `npx vitest run __tests__/required-agreement __tests__/api` 와 `npx tsc --noEmit` 를 실행한다.** 기존 API 테스트는 상태 RPC 모의가 없어 깨질 수 있다. 그 테스트에는 `agreed` 모의를 넣는다. 단언을 약하게 바꾸지 않는다.

### Task 3: 미들웨어 화면 판정

**Files:**
- Create: `lib/required-agreement/page-gate.ts`, `__tests__/lib/required-agreement/page-gate.test.ts`, `__tests__/middleware/required-agreement-gate.test.ts`, `__tests__/required-agreement/member-page-inventory.test.ts`
- Modify: `middleware.ts`, `__tests__/helpers/auth-session-fixture.ts` (상태 RPC 응답을 지정하는 선택 항목)

**Interfaces:**
- Consumes: `readAgreementGate`, `AgreementGate`, `agreementPathKind`, `agreementPagePath`, `localeOfPath` (T1).
- Produces:

```ts
// page-gate.ts
export type PageGateDecision =
  | { action: 'pass' }
  | { action: 'redirect'; location: string }
  | { action: 'json'; status: 401 | 403 | 503; code: 'UNAUTHORIZED' | 'REQUIRED_AGREEMENT' | 'ACCOUNT_INACTIVE' | 'REQUIRED_AGREEMENT_UNAVAILABLE' };
export function decidePageGate(input: { gate: AgreementGate; method: string; pathname: string; search: string; lang: string }): PageGateDecision;
```

판정표(로그인한 요청, 면제가 아닌 경로):

| 상태 | `GET`·`HEAD` | 그 밖의 메서드 |
|---|---|---|
| `agreed` | 통과 | 통과 |
| `required` | 동의 화면으로 리디렉션(`returnTo` = 경로 + 쿼리) | `403 REQUIRED_AGREEMENT` |
| `forbidden` | 동의 화면으로 리디렉션(`reason=inactive`) | `403 ACCOUNT_INACTIVE` |
| `unavailable`, `session-expired` | 회원 화면: 리디렉션(`reason=unavailable`). 공개 화면: 통과 | `503 REQUIRED_AGREEMENT_UNAVAILABLE` |

미들웨어 규칙:
- 판정은 `userId` 가 있을 때만, 탈퇴 회원 확인과 같은 자리에서 한다. 상태 RPC 와 `deleted_at` 조회를 `Promise.all` 로 함께 보낸다. 탈퇴 판정이 먼저다.
- 면제 경로와 비로그인 요청은 상태 RPC 를 부르지 않는다.
- 리디렉션은 307 이다. 리디렉션과 JSON 응답에 `Cache-Control: private, no-store` 를 넣고 `sessionCookies.applyTo(response)` 를 부른다.
- 언어는 경로의 언어, 없으면 미들웨어가 탈퇴 회원 리디렉션에 쓰는 언어 결정과 같은 값이다.

- [ ] **Step 1: `decidePageGate` 테스트를 쓴다.** 위 판정표의 모든 칸과, 면제 경로 입력에서 `pass` 를 단언한다.
- [ ] **Step 2: 미들웨어 테스트를 쓴다.** 다음을 단언한다.
  - 비로그인 `/ko/vote`: 상태 RPC 호출 0번.
  - `agreed` `/ko/mypage`: 통과.
  - `required` `GET /ko/vote/12?tab=a`: 307, `Location` 이 `/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da`, `Cache-Control: private, no-store`.
  - `required` 이고 경로가 `/ko/terms`·`/ko/privacy`·`/ko/login`·`/ko/required-agreement`: 통과, 상태 RPC 호출 0번.
  - `required` `POST /ko/mypage`: 403 JSON. `Location` 헤더 없음.
  - `unavailable` `/ko/mypage`: `reason=unavailable` 리디렉션. `unavailable` `/ko/vote`: 통과.
  - `forbidden` `/ko/vote`: `reason=inactive` 리디렉션.
  - 탈퇴 회원이면서 `required`: 기존 `/ko/login?error=withdrawn` 리디렉션.
  - 미들웨어가 토큰을 갱신한 요청의 리디렉션 응답에 새 세션 쿠키가 실린다.
  - 차트 호스트 요청과 `?code=` OAuth 콜백: 상태 RPC 호출 0번, 기존 결과와 같다.
- [ ] **Step 3: 회원 화면 목록 테스트를 쓴다.** `app/**/page.tsx` 와 `layout.tsx` 중 `@/lib/supabase/server` 에서 세션을 읽는 함수(`getServerUser`, `createSupabaseServerClient`, `withAuth`, `withAuthAndWithdrawalCheck`)를 임포트하는 파일을 나열한다. 파일 경로에서 URL 경로를 만든다. 그 경로의 `agreementPathKind` 는 `member` 또는 `exempt` 여야 한다. 예외는 이유와 함께 테스트 안의 목록에 적는다.
- [ ] **Step 4: 세 테스트를 실행해 실패를 확인한다.**
- [ ] **Step 5: `page-gate.ts` 를 구현하고 `middleware.ts` 에 연결한다.**
- [ ] **Step 6: `npx vitest run __tests__/middleware __tests__/lib/required-agreement __tests__/required-agreement` 와 `npx tsc --noEmit` 를 실행한다.**

### Task 4: 웹 본인 탈퇴 경로

**Files:**
- Create: `app/api/account/self-delete/route.ts`, `__tests__/api/account-self-delete.test.ts`
- Modify: `lib/required-agreement/route-inventory.ts` (`SELF_RIGHTS` 항목)

**Interfaces:**
- Consumes: `SELF_DELETE_CONFIRMATION`, `decodeJwtClaims` (T1). `lib/supabase/session-cookies.ts` 의 `parseCookiePairs`·`resolveSessionCookies`·`sessionKeyOf`·`accessTokenOf`. `reviewLoginEmail()`.
- Produces: `POST /api/account/self-delete`, 본문 `{ userId: string, sessionId: string, confirmation: 'DELETE_MY_ACCOUNT' }`.

| 조건 | 응답 |
|---|---|
| `Origin` 이 없거나 요청 출처와 다름, 또는 `Sec-Fetch-Site` 가 `same-origin` 이 아님 | `403 CROSS_ORIGIN_REJECTED` |
| `Content-Type` 이 `application/json` 이 아님 | `415 UNSUPPORTED_MEDIA_TYPE` |
| 세션 쿠키에 토큰 없음, `getUser(token)` 실패, `sub` 불일치, 익명 사용자 | `401 UNAUTHORIZED` |
| 인증 서버 일시 장애 | `503 AUTH_UNAVAILABLE` (`Retry-After: 5`) |
| 본문 키가 정확히 세 개가 아님, 형식 오류 | `400 INVALID_REQUEST` |
| `userId` 가 토큰의 사용자와 다름 | `403 SELF_ONLY` |
| `sessionId` 가 토큰의 `session_id` 와 다름 | `409 SESSION_CHANGED` |
| `confirmation` 불일치 | `400 CONFIRMATION_REQUIRED` |
| 결제 심사 계정(D10) | `403 SELF_DELETE_NOT_ALLOWED` |
| `delete-user` 가 401·403 | `403 SELF_DELETE_REJECTED` |
| `delete-user` 가 그 밖의 오류 또는 예외 | `502 SELF_DELETE_FAILED` |
| 성공 | `200 { success: true }` |

규칙:
- 토큰은 요청의 세션 쿠키에서 직접 읽는다. 토큰을 갱신하지 않는다. 만료된 토큰은 401 이다.
- 세션을 저장하지 않는 클라이언트(anon 키, `persistSession: false`, `autoRefreshToken: false`)로 `getUser(token)` 과 `functions.invoke('delete-user', { body: { userId }, headers: { Authorization: 'Bearer ' + token } })` 를 부른다. `service_role` 을 쓰지 않는다.
- 응답에 `Set-Cookie` 를 넣지 않는다. 서버에서 `signOut` 하지 않는다.
- 동의 상태를 보지 않는다. 모든 응답은 `Cache-Control: no-store` 다.

- [ ] **Step 1: 위 표의 각 행과 다음을 단언하는 테스트를 쓴다.** 거절된 모든 경우에 `delete-user` 호출이 0번이다. 성공한 경우 호출의 `Authorization` 이 요청 토큰이고 본문이 `{ userId }` 다. 모든 응답에 `set-cookie` 헤더가 없다.
- [ ] **Step 2: `npx vitest run __tests__/api/account-self-delete.test.ts` 로 실패를 확인한다.**
- [ ] **Step 3: 경로를 구현하고 분류표에 등록한다.**
- [ ] **Step 4: 같은 명령과 `npx vitest run __tests__/required-agreement`, `npx tsc --noEmit` 를 실행한다.**

### Task 5: 동의 화면과 문구

**Files:**
- Create: `app/[lang]/(auth)/required-agreement/page.tsx`, `components/client/auth/required-agreement/RequiredAgreementScreen.tsx`, `components/client/auth/required-agreement/useRequiredAgreement.ts`, `lib/required-agreement/browser-transport.ts`, `lib/required-agreement/browser-identity.ts`
- Modify: `scripts/rendering-modes.js` (`'[lang]/(auth)/required-agreement/page.tsx': { kind: 'static-shell' }`), `public/locales/*.json` (12개)
- Test: `__tests__/components/required-agreement/RequiredAgreementScreen.test.tsx`, `__tests__/lib/required-agreement/browser-identity.test.ts`

**Interfaces:**
- Consumes: `createRequiredAgreementClient`, `AgreementIdentity`, `requiredAgreementErrorKind`, `safeReturnPath`, `SELF_DELETE_API_PATH`, `SELF_DELETE_CONFIRMATION`, `decodeJwtClaims` (T1). `POST /api/account/self-delete` 계약(T4). `useLogout`(`lib/auth/logout.ts`), `createBrowserSupabaseClient`, `useLanguageStore`.
- Produces:

```ts
// browser-transport.ts — `.rpc(name, params).setHeader('Authorization', 'Bearer ' + accessToken)` 로 토큰을 고정한다.
export const browserAgreementTransport: AgreementRpcTransport;
// browser-identity.ts — 저장된 세션을 읽기만 한다. 세션이 없으면 null.
export function readBrowserIdentity(): Promise<AgreementIdentity | null>;
```

화면 상태와 동작:

| 상태 | 조건 | 화면 |
|---|---|---|
| `checking` | 처음, 재확인 중 | 확인 중 문구 |
| `signed-out` | 세션 없음, 또는 오류 `SESSION` | `/${lang}/login` 으로 `location.replace` |
| `required` | 상태가 동의 미완료 | 계정 이메일, 체크박스 두 개(해제), 약관·개인정보 링크(새 탭, `rel="noopener noreferrer"`), 제출 버튼, 로그아웃, 탈퇴 링크 |
| `agreed` | 상태가 동의 완료 | `reason` 이 없으면 `location.replace(safeReturnPath(returnTo, lang))`. `reason` 이 있으면 `계속하기` 버튼(D4) |
| `inactive` | 오류 `FORBIDDEN` | 안내 문구와 로그아웃만 |
| `unavailable` | 오류 `UNAVAILABLE`·`CONTRACT`·`NOT_INSTALLED`·`MISMATCH`·`OUTCOME_UNKNOWN` | 오류 문구와 `다시 시도`(상태를 다시 읽는다) |

- 제출 버튼은 두 체크박스가 모두 선택됐을 때만 활성이다. 제출 중에는 버튼·체크박스·탈퇴가 비활성이다. 제출은 한 번에 하나만 보낸다.
- 제출이 확인되면 `location.replace(safeReturnPath(returnTo, lang))` 로 이동한다. 클라이언트 라우터로 이동하지 않는다.
- `visibilitychange`(보임), `focus`, `pageshow`(`persisted`) 에서 신원을 다시 읽는다. `key` 가 바뀌었으면 체크박스와 오류를 지우고 상태를 다시 읽는다. 진행 중인 이전 신원의 응답은 버린다.
- 탈퇴: 링크를 누르면 경고 문구, 확인 체크박스(해제), `탈퇴하기`·`취소` 버튼을 보여 준다. 확인 체크박스가 선택됐을 때만 `탈퇴하기` 가 활성이다. `POST /api/account/self-delete` 가 200 이면 저장된 세션이 같은 `key` 일 때만 `signOut({ scope: 'local' })` 하고 `/${lang}/login` 으로 `location.replace` 한다. 그 밖의 응답이면 실패 문구를 보여 주고 화면에 머문다.
- `page.tsx` 는 `robots: { index: false, follow: false }` 메타데이터를 내고 화면 컴포넌트만 렌더링한다. 서버에서 세션을 읽지 않는다.

문구(ko / en). 나머지 10개 언어는 이 뜻을 그대로 옮긴다. 법적 동의 문구는 의역하지 않는다.

| 키 | ko | en |
|---|---|---|
| `required_agreement_title` | 약관 동의 | Terms agreement |
| `required_agreement_description` | Picnic을 이용하려면 아래 필수 약관에 동의해 주세요. | To use Picnic, please agree to the required terms below. |
| `required_agreement_account_label` | 로그인 계정 | Signed in as |
| `required_agreement_terms_label` | [필수] 서비스 이용약관에 동의합니다. | [Required] I agree to the Terms of Service. |
| `required_agreement_privacy_label` | [필수] 개인정보 처리방침에 동의합니다. | [Required] I agree to the Privacy Policy. |
| `required_agreement_view_terms` | 서비스 이용약관 보기 | View the Terms of Service |
| `required_agreement_view_privacy` | 개인정보 처리방침 보기 | View the Privacy Policy |
| `required_agreement_submit` | 동의하고 계속하기 | Agree and continue |
| `required_agreement_submitting` | 저장하고 있습니다… | Saving… |
| `required_agreement_checking` | 동의 상태를 확인하고 있습니다… | Checking your agreement status… |
| `required_agreement_continue` | 계속하기 | Continue |
| `required_agreement_retry` | 다시 시도 | Try again |
| `required_agreement_sign_out` | 로그아웃 | Sign out |
| `required_agreement_error_session_changed` | 로그인 계정이 바뀌었습니다. 현재 계정의 동의 상태를 다시 확인합니다. | The signed-in account changed. Checking the agreement status of the current account. |
| `required_agreement_error_inactive` | 이 계정으로는 서비스를 이용할 수 없습니다. | This account cannot use the service. |
| `required_agreement_error_invalid` | 서비스 이용약관과 개인정보 처리방침에 모두 동의해야 합니다. | You must agree to both the Terms of Service and the Privacy Policy. |
| `required_agreement_error_unavailable` | 동의 상태를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요. | We could not check your agreement status. Please try again later. |
| `required_agreement_error_outcome_unknown` | 동의가 저장되었는지 확인하지 못했습니다. 다시 시도를 눌러 상태를 확인해 주세요. | We could not confirm that your agreement was saved. Select Try again to check the status. |
| `required_agreement_withdraw_link` | 동의하지 않고 탈퇴하기 | Delete my account instead |
| `required_agreement_withdraw_title` | 회원 탈퇴 | Delete account |
| `required_agreement_withdraw_warning` | 탈퇴하면 계정과 보유한 스타캔디를 포함한 모든 정보가 삭제되며 복구할 수 없습니다. | Deleting your account permanently removes the account and all of its data, including Star Candy. This cannot be undone. |
| `required_agreement_withdraw_ack` | 위 내용을 확인했으며 탈퇴합니다. | I understand and want to delete my account. |
| `required_agreement_withdraw_confirm` | 탈퇴하기 | Delete my account |
| `required_agreement_withdraw_cancel` | 취소 | Cancel |
| `required_agreement_withdraw_failed` | 탈퇴를 완료하지 못했습니다. 잠시 후 다시 시도해 주세요. | We could not delete your account. Please try again later. |
| `login_terms_intro` (값 변경, D11) | 로그인 후 | After signing in, you must agree to our |
| `login_terms_outro` (값 변경, D11) | 에 동의해야 서비스를 이용할 수 있습니다. | to use Picnic. |

- [ ] **Step 1: 화면 테스트를 쓴다.** 다음을 단언한다.
  - 처음에 두 체크박스가 해제이고 제출 버튼이 비활성이다. 하나만 선택해도 비활성이다.
  - 둘 다 선택하고 제출하면 `submit` 이 `{ termsAccepted: true, privacyAccepted: true }` 로 한 번 불리고, 확인 뒤 `location.replace` 가 `safeReturnPath` 결과로 불린다.
  - `returnTo=//evil.example` 이면 `/${lang}` 로 간다.
  - 제출 중 버튼을 다시 눌러도 `submit` 은 한 번이다.
  - 제출이 `OUTCOME_UNKNOWN` 이면 이동하지 않고 `다시 시도` 를 보여 준다. `다시 시도` 뒤 상태가 동의 완료이면 이동한다.
  - 포커스 이벤트에서 신원 `key` 가 바뀌면 체크박스가 해제되고 새 신원으로 상태를 읽는다. 이전 신원의 늦은 응답은 화면을 바꾸지 않는다.
  - 세션이 없으면 `/${lang}/login` 으로 간다.
  - `reason=unavailable` 이고 상태가 동의 완료이면 자동으로 이동하지 않고 `계속하기` 를 보여 준다.
  - `FORBIDDEN` 이면 제출 양식과 탈퇴 링크가 없고 로그아웃이 있다.
  - 탈퇴: 확인 체크박스 전에는 `탈퇴하기` 가 비활성이다. 요청 본문이 `{ userId, sessionId, confirmation: 'DELETE_MY_ACCOUNT' }` 다. 실패 응답이면 화면에 머문다.
  - 약관·개인정보 링크가 `/${lang}/terms`, `/${lang}/privacy`, `target="_blank"` 다.
- [ ] **Step 2: 테스트를 실행해 실패를 확인한다.**
- [ ] **Step 3: 화면, 훅, 전송, 신원 읽기, `page.tsx` 를 구현한다.** 모양은 `components/client/auth/login/LoginScreen.tsx` 를 따른다.
- [ ] **Step 4: 12개 언어 파일에 키를 넣고 `login_terms_intro`·`login_terms_outro` 값을 바꾼다. `scripts/rendering-modes.js` 에 항목을 넣는다.**
- [ ] **Step 5: `npx vitest run __tests__/components/required-agreement __tests__/lib/required-agreement`, 언어 키 집합 테스트, 렌더링 방식 테스트, `npm run i18n:check`, `npx tsc --noEmit` 를 실행한다.**

### Task 6: 브라우저의 403 처리와 부수 효과 억제

**Files:**
- Create: `lib/required-agreement/handle-required-agreement.ts`, `__tests__/lib/required-agreement/handle-required-agreement.test.ts`
- Modify: `components/client/vote/dialogs/useVoteDialog.ts`, T2 가 막은 경로를 부르는 브라우저 호출부(지갑, 결제 시작, 업로드, 스토리지 서명, QnA), `components/layouts/FirebaseMessagingInitializer.tsx`, 프로필 언어를 쓰는 호출부(`useLocaleRouter`, `LanguageSyncProvider` 주변)

**Interfaces:**
- Consumes: `agreementPagePath`, `localeOfPath` (T1).
- Produces:

```ts
export function isRequiredAgreementResponse(status: number, body: unknown): boolean; // 403 이고 body.code === 'REQUIRED_AGREEMENT'
/** 현재 경로 + 쿼리를 returnTo 로 동의 화면에 `location.assign` 한다. 이미 동의 화면이면 아무것도 하지 않는다. */
export function redirectToRequiredAgreement(win?: Window): void;
```

- [ ] **Step 1: 테스트를 쓴다.** `isRequiredAgreementResponse` 는 403 과 코드가 모두 맞을 때만 `true` 다. `redirectToRequiredAgreement` 는 `/ko/vote/12?tab=a` 에서 `/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da` 로 간다. 투표 대화상자: 제출이 `403 REQUIRED_AGREEMENT` 이면 `redirectToRequiredAgreement` 가 한 번 불리고 제출 요청은 한 번뿐이다. FCM: 프로필이 없으면 `register-push-token` 호출과 알림 권한 요청이 0번이다. 프로필이 로드되면 등록한다. 언어 쓰기: 프로필이 없으면 `user_profiles` 갱신이 0번이다.
- [ ] **Step 2: 테스트를 실행해 실패를 확인한다.**
- [ ] **Step 3: 도우미를 구현하고 호출부에 연결한다.** `grep -rn "api/user/wallet\|api/payment/orders\|paypal/create-order\|api/uploads/presign\|api/storage/signed-url\|api/qna/messages\|api/vote/submit" components hooks lib app --include=*.ts --include=*.tsx` 로 호출부를 찾는다. 응답을 읽는 자리에서 `isRequiredAgreementResponse` 를 확인한다. 호출부를 바꾸지 않은 곳은 이유와 함께 보고한다.
- [ ] **Step 4: `npx vitest run` (전체)와 `npx tsc --noEmit`, `npm run lint` 를 실행한다.**

### Task 7: 운영 문서

**Files:**
- Create: `docs/required-agreement.md`

- [ ] **Step 1: 다음을 적는다.** 판정 위치(미들웨어, 회원 API), 응답 계약, 면제 경로, 새 API 경로를 만들 때의 규칙(분류표 등록, `MEMBER` 는 `requireAgreementForUser` 호출), 출시 전 확인(결제 심사 계정이 직접 동의했는지, Vercel Preview 가 운영 Supabase 를 쓰는지), 알려진 한계(브라우저가 Supabase 를 직접 부르는 요청은 공용 서버 차단 단계의 몫).

### Task 8: 검증과 리뷰 (조정자)

- [ ] `npx vitest run`, `npx tsc --noEmit`, `npm run lint`, `npm run i18n:check` 가 통과한다.
- [ ] 로컬 개발 서버와 가짜 Supabase(HTTP 스텁)로 브라우저 흐름을 확인한다: 미동의 로그인 → 동의 화면 → 제출 → 원래 화면, 동의한 회원은 리디렉션 없음, 미동의 투표는 403.
- [ ] Claude 적대적 리뷰와 Codex 독립 리뷰(`gpt-6.2-sol`/high)를 통과한다.
- [ ] 푸시·PR·배포는 사용자 승인 뒤에 한다.
