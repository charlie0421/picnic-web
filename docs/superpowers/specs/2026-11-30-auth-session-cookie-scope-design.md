# 로그인 쿠키 범위 통일

- 날짜: 2026-11-30
- 상태: 구현·시험 완료, 1차 교차 검토 반영
- PR #154. PR #150(OAuth 콜백에서 middleware 가 PKCE 검증값을 지우지 않게 함)의 커밋을 포함한다. #150 만 따로 배포하지 않는다 — 다른 화면과 API 의 같은 문제가 남는다.

## 증상

로그인이 `/auth/auth-code-error?...Could not exchange authorization code for a session.` 으로 끝난다. 이 주소는 404 화면이다.
쿠키를 직접 지우기 전까지 다시 로그인할 수 없다.

## 원인

1. 로그인 쿠키(`sb-api-auth-token`, 길면 조각 `.0`·`.1`…)를 두 범위로 쓴다.
   - `.picnic.fan`: `/api/auth/callback`, `lib/supabase/server.ts`
   - 호스트 전용: middleware, 브라우저 클라이언트
2. 브라우저는 범위가 다른 같은 이름의 쿠키를 따로 보관하고 함께 보낸다.
3. 읽는 쪽마다 고르는 사본이 다르다. 브라우저 클라이언트는 첫 번째, Next `RequestCookies` 는 마지막을 읽는다.
4. 두 쪽이 다른 refresh token 으로 갱신한다. Supabase 는 지난 토큰의 재사용으로 보고 세션을 폐기한다.
5. 폐기된 뒤에는 middleware 의 갱신이 요청마다 실패한다. auth-js 는 세션을 지우면서 PKCE 검증값도 지운다.
   진행 중이던 로그인은 코드를 교환하지 못한다.

운영 로그로 확인한 내용
- 2026-11-30 에 실패한 로그인에는 `/callback` 뒤에 `/token?grant_type=pkce` 가 없다. 그 앞뒤로 `supabase-ssr` 의 갱신 400 이 있다.
- 같은 증상은 2026-11-25 와 11-29 에도 있다. 2026-11-30 08:03 UTC 의 #148 배포가 원인이 아니다.
- 서버 갱신 154건 중 135건이 실패했다. `preview.picnic.fan` 이 `.picnic.fan` 쿠키를 함께 쓰면서 재사용이 늘었다.
- `.picnic.fan` 공유에 의존하는 서비스는 확인되지 않았다. `picnic.fan` 은 Vercel 이 `www.picnic.fan` 으로 보낸다(307).

## 결정

| 항목 | 결정 | 이유 |
|---|---|---|
| 쓰는 범위 | 모두 호스트 전용 | 사본이 하나면 고를 것이 없다. 다른 하위 도메인과 세션을 나누지 않는다 |
| 사본이 겹쳤을 때 읽기 | `expires_at` 이 가장 늦은 세션 하나. middleware·서버·브라우저가 같은 함수를 쓴다 | 마지막에 갱신된 토큰만 유효하다 |
| `.picnic.fan` 사본 | 세션을 쓸 때마다 같은 이름을 만료시킨다 | 로그아웃 없이 이전한다 |
| 조각 쿠키 | 하나라도 쓰면 전부 다시 쓴다 | 바뀌지 않은 조각이 `.picnic.fan` 사본에만 있을 수 있다 |
| 정리만 하는 서버 응답 | 쓰지 않는다 | 늦게 도착한 응답이 그사이 갱신된 세션을 옛 값으로 덮을 수 있다 |
| 갱신에 실패한 서버 응답 | 세션을 지우지 않는다. 탈퇴 차단과 로그아웃만 지운다 | 늦게 도착한 미리 읽기 응답이 그사이 다른 탭이 한 로그인을 지울 수 있다. 폐기된 세션은 브라우저가 지운다 |
| 한 요청의 여러 클라이언트 | 읽을 때마다 `cookies()` 를 다시 본다 | 앞선 클라이언트가 갱신한 세션은 원본 헤더에 없다 |
| 남은 사본의 정리 | 브라우저 클라이언트를 만들 때 `.picnic.fan` 사본을 지우고 다시 읽어 범위를 나눈다 | 두 사본을 섞지 않고 정확히 나눌 수 있다 |
| 같은 초에 발급된 두 사본 | 브라우저는 호스트 전용, 서버는 나중 것 | 지금 코드는 호스트 전용으로만 쓰므로 `.picnic.fan` 사본이 더 오래됐다 |
| PKCE 검증값 | 코드 교환만 지운다. 폐기된 세션을 지우는 브라우저 탭도 지우지 않는다 | 세션 정리가 다른 탭의 로그인을 끊지 않는다. 사용자가 누른 로그아웃은 예외다 |
| `Secure` | picnic.fan 의 https 응답과 브라우저 쓰기에 붙인다 | 콜백이 붙인 속성을 갱신이 떼지 않는다 |
| 로그인을 마칠 호스트 | 콜백이 picnic.fan 하위 호스트에서 돌면 그 호스트로 돌아간다 | 세션이 그 호스트에만 있다 |
| 로그인 페이지의 탈퇴 계정 | 세션을 끊고 페이지는 그대로 보낸다 | 코드 없이 돌아온 콜백과 교환 실패가 로그인 페이지로 온다 |
| 코드 교환 중의 옛 세션 | 클라이언트에 보이지 않는다 | `createServerClient` 는 만들자마자 만료된 세션을 교환과 동시에 갱신한다 |
| 교환 실패 | `/{lang}/login?error=auth_exchange_failed` | 404 대신 안내한다. 오류 내용은 주소에 싣지 않는다 |

### 고르지 않은 방법

- **`.picnic.fan` 으로 통일**: 브라우저와 middleware 의 호스트 전용 사본이 남는다. 하위 도메인이 계속 세션을 나눈다.
- **쿠키 이름 변경**: 사본이 겹치지 않지만 모든 사용자가 로그아웃되거나, 옛 이름을 읽는 이전 코드가 따로 필요하다. 롤백하면 다시 로그아웃된다.
- **middleware 가 겹친 사본을 바로 다시 쓰기**: 늦게 도착한 응답이 갱신된 세션을 덮는다(위 표).

## 구성

| 파일 | 역할 |
|---|---|
| `lib/supabase/session-cookies.ts` | 해석(`resolveSessionCookies`), 쓰기 계획(`planSessionCookies`), 요청 단위 저장소(`createSessionCookieStore`) |
| `lib/supabase/next-session-cookies.ts` | Next `cookies()` 위의 저장소. 서버 컴포넌트·라우트 핸들러·서버 액션 |
| `lib/supabase/browser-session-cookies.ts` | 브라우저 쿠키 저장소. 만들 때 한 번 정리한다 |
| `middleware.ts` | 저장소를 쓰고, 겹친 요청이면 고른 사본만 남긴 `Cookie` 헤더를 페이지에 넘긴다 |
| `app/api/auth/callback`, `exchange-code`, `logout` | 저장소를 쓴다 |
| `lib/supabase/server.ts`, `utils/supabase-server-client.ts` | `next-session-cookies.ts` 를 쓴다 |
| `lib/supabase/storage-cleanup.ts` | 브라우저 로그아웃이 `.picnic.fan` 사본도 지운다 |
| `hooks/auth/useOAuthError.ts` | 번역이 준비된 뒤에 안내한다. 주소만 고치고 페이지를 다시 만들지 않는다 |

Next `cookies()` 는 이름마다 하나만 쓰므로 `.picnic.fan` 사본을 만료시킬 수 없다. 그래서 세션 조각을 전부 호스트 전용으로 쓴다.
남은 사본은 다음 페이지 요청의 갱신이나 브라우저가 정리한다. 그때까지 모든 곳이 새 사본을 고른다.

## 확인

- 단위·통합: 실제 `@supabase/ssr`·auth-js, RFC 6265 쿠키 저장소(jsdom), 토큰을 회전하는 가짜 Auth 서버.
- 실제 브라우저: production 빌드를 `www.picnic.fan:53931`(로컬 프록시)로 띄우고 Chromium·Firefox·WebKit 에서 같은 시나리오를 돌렸다.
- 수정 전 코드에서는 같은 시험이 실패한다. 결과는 PR 본문에 적는다.

## 배포 뒤 확인할 값

1. Supabase edge 로그에서 `supabase-ssr` 의 `/token?grant_type=refresh_token` 400 비율이 줄어드는지 본다.
2. `/callback` 수와 `/token?grant_type=pkce` 수의 차이가 줄어드는지 본다.
3. Auth 로그의 "Possible abuse attempt" 수가 줄어드는지 본다.

로그를 조회할 때 `request.search` 를 출력하지 않는다. 일회용 로그인 코드가 들어 있다.

## 남는 한계

- 서버는 두 사본의 범위를 알 수 없다. 조각의 순서가 엇갈리면 새 토큰에 옛 사본의 사용자 정보가 이어진 세션을 **읽을** 수 있다.
  토큰은 항상 새것이고, 서버는 갱신해서 받은 세션 전체만 쓰므로 섞인 세션이 저장되지 않는다.
- 같은 초에 두 번 갱신된 두 사본은 서버가 구별하지 못한다. 잘못 고르면 다음 갱신에서 세션이 폐기되고, 다시 로그인하면 된다.
- 브라우저의 정리는 `document.cookie` 를 여러 번 읽고 쓴다. 그 사이(수 마이크로초)에 도착한 응답의 쿠키를 덮을 수 있다. 사본이 겹친 브라우저에서 한 번만 일어난다.
- 사용자가 누른 로그아웃은 `Clear-Site-Data: "cookies"` 로 검증값까지 지운다(이전과 같다).
- 배포 전에 열어 둔 탭은 옛 번들을 쓴다. 새로 고칠 때까지 첫 번째 사본을 읽는다.
- 옛 코드로 만든 Preview 배포는 계속 `.picnic.fan` 에 쓴다. `preview.picnic.fan` 을 쓰는 사람의 `www` 세션에 영향을 줄 수 있다.
  새 코드가 `preview.picnic.fan` 에 배포되면 멈춘다.
- `preview.picnic.fan` 에서 세션을 갱신하면 `.picnic.fan` 사본이 만료된다. `www` 에 그 사본만 있던 사람은 `www` 에서 다시 로그인한다.
- `.picnic.fan` 에 쿠키를 쓸 수 있는 하위 도메인이 공격당하면 다른 세션을 심을 수 있다. 이전에도 같았고 이 변경은 이를 막지 않는다.
- 서명은 여기서 검증하지 않는다. 고른 사본의 검증은 이전과 같이 Supabase 클라이언트가 한다.

## 되돌리기

PR 을 되돌리면 된다. 쿠키 이름과 값의 형식은 그대로라서 로그아웃되지 않는다. 되돌린 코드는 다시 두 범위에 쓴다.
