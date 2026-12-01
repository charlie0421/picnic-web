# 로그인 실패 화면

- 날짜: 2026-12-01
- 상태: 구현·시험 완료
- 앞선 변경: PR #154 가 로그인 실패의 원인(두 범위의 로그인 쿠키)을 없앴다. 이 변경은 남은 실패를 안내하는 화면이다.

## 요구

로그인에 실패하면 404 화면이나 로그인 화면의 짧은 문구가 아니라 전용 화면을 보여 준다.

## 결정

| 항목 | 결정 | 이유 |
|---|---|---|
| 주소 | `/{lang}/login/error?reason=…` | 언어별 경로와 로그인 레이아웃을 그대로 쓴다 |
| 이유 값 | `exchange_failed`, `cancelled`, `check_failed` 셋. 모르는 값은 `exchange_failed` 로 본다 | 오류 내용은 주소와 화면에 싣지 않는다 |
| 취소 구별 | 제공자의 `access_denied`(오류 코드가 없을 때)와 `user_cancelled*` 만 `cancelled` | 사용자가 그만둔 것을 실패로 안내하지 않는다. 정지된 계정도 `access_denied` 로 오지만 `error_code` 가 함께 온다 |
| 렌더링 | 정적 껍데기. 이유는 브라우저가 주소에서 읽는다 | 서버가 요청마다 그릴 내용이 없다 |
| 검색 | `noindex, nofollow` | 검색 결과에 나올 화면이 아니다 |
| 버튼 | 다시 로그인, 홈으로 돌아가기, 로그인 정보 지우고 다시 로그인 | 남은 쿠키가 원인이면 사용자가 스스로 푼다 |
| 지우기 | `POST /api/auth/logout`(5초 제한) 뒤에 `clearBrowserAuthState()` | 서버가 두 범위의 쿠키를 만료시킨다. 서버에 닿지 못해도 브라우저가 지울 수 있는 것은 지운다 |
| 자동 지우기 | 하지 않는다 | 실패 화면을 여는 것만으로 유효한 세션을 잃으면 안 된다 |
| 로그인된 방문자 | 다시 로그인과 지우기를 보이지 않고 홈만 보인다 | 다른 탭에서 로그인을 마친 사람이 세션을 지우지 않게 한다 |
| 탈퇴한 계정 | 바꾸지 않는다(`/{lang}/login?error=withdrawn`) | 로그인 화면에 이미 별도 안내가 있다 |

## 실패 화면으로 오는 경로

| 경로 | 이유 |
|---|---|
| `/api/auth/callback` 의 코드 교환 실패 | `exchange_failed` |
| `/api/auth/callback` 의 코드 없음 | 제공자의 오류에 따라 `cancelled` 또는 `exchange_failed` |
| `/api/auth/callback` 의 회원 조회 실패 | `check_failed` |
| `/auth/callback`, `/auth/callback/{provider}` 의 코드 없음 | 제공자의 오류에 따라 `cancelled` 또는 `exchange_failed` |
| `/api/auth/v1/callback` 의 처리 실패 | `exchange_failed` |
| 브라우저 콜백(`AuthCallbackClient`)의 처리 실패 | `exchange_failed`. 경고창은 없앴다 |
| 예전 주소 `/auth/auth-code-error`(언어 유무 모두) | `exchange_failed`(기본값). `next.config.js` 의 임시 이동 |

## 확인

- 단위 시험: 이유 판정, 화면의 세 문구, 지우기의 순서와 서버 실패, 로그인된 방문자, 이동 규칙.
- 브라우저 시험(가짜 Supabase, Chromium·Firefox·WebKit): 실패 경로마다 화면이 열리는지, 지운 뒤 두 범위의 쿠키가 비는지, 12개 언어의 문구, 320px 폭에서 넘치지 않는지.
- Replay 합성 검사 두 단계: 투표 화면의 스타일이 바뀌지 않는다. 새 Tailwind 클래스는 쓰지 않았다.

## 되돌리기

이 PR 을 되돌리면 실패한 로그인은 다시 `/{lang}/login?error=auth_exchange_failed` 로 간다(PR #154 의 동작). 데이터 변경은 없다.
