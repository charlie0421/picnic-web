'use client';

/**
 * 동의 화면의 브라우저 신원 (PICNIC-3353).
 *
 * 저장된 세션을 읽기만 한다. 세션을 만들거나 지우지 않는다(본인 탈퇴 성공 뒤의
 * signOutLocalIfCurrent 만 예외). key 는 `사용자:session_id` 라 같은 사용자의 새 로그인도
 * 다른 신원이다. 토큰 갱신은 같은 세션이라 key 가 바뀌지 않는다.
 */
import type { AgreementIdentity } from './client';
import { decodeJwtClaims } from './contract';

export interface BrowserAgreementIdentity extends AgreementIdentity {
  /** 본인 탈퇴 요청에 싣는 session_id 클레임. 없으면 탈퇴를 요청하지 않는다. */
  sessionId: string | null;
  /** 화면에 보여 줄 계정 이메일. */
  email: string | null;
}

type AuthClient = {
  getSession(): Promise<{ data: { session: unknown }; error: unknown }>;
  signOut(options: { scope: 'local' }): Promise<{ error: unknown }>;
};

async function browserAuth(): Promise<AuthClient> {
  // 사전 렌더링에서 브라우저 클라이언트를 만들지 않도록 호출 시점에 불러온다.
  const { createBrowserSupabaseClient } = await import('@/lib/supabase/client');
  return createBrowserSupabaseClient().auth as unknown as AuthClient;
}

/** 저장된 세션 객체를 신원으로 바꾼다. 형식이 맞지 않거나 사용자가 서로 다르면 null. */
export function identityFromSession(session: unknown): BrowserAgreementIdentity | null {
  if (typeof session !== 'object' || session === null) return null;
  const value = session as { access_token?: unknown; user?: { id?: unknown; email?: unknown } };
  const accessToken = value.access_token;
  if (typeof accessToken !== 'string' || accessToken.length === 0) return null;
  const claims = decodeJwtClaims(accessToken);
  const sub = typeof claims?.sub === 'string' ? claims.sub : null;
  const userId = typeof value.user?.id === 'string' ? value.user.id : sub;
  if (!userId) return null;
  // 세션 사용자와 토큰 주체가 다르면 어느 쪽도 믿지 않는다.
  if (sub !== null && sub !== userId) return null;
  const sessionId = typeof claims?.session_id === 'string' && claims.session_id ? claims.session_id : null;
  // session_id 가 없으면 토큰마다 다른 신원으로 본다. 상태가 다른 세션으로 새지 않는다.
  const key = `${userId}:${sessionId ?? `token:${accessToken}`}`;
  const email = typeof value.user?.email === 'string' && value.user.email ? value.user.email : null;
  return { key, userId, accessToken, sessionId, email };
}

/**
 * 지금 브라우저에 저장된 세션의 신원. 세션이 없으면 null.
 * 세션 없이 오류만 오면(갱신 일시 장애 등) 로그아웃으로 단정하지 않고 던진다.
 */
export async function readBrowserIdentity(): Promise<BrowserAgreementIdentity | null> {
  const { data, error } = await (await browserAuth()).getSession();
  const session = data?.session ?? null;
  if (!session) {
    if (error) throw new Error('BROWSER_SESSION_UNAVAILABLE');
    return null;
  }
  return identityFromSession(session);
}

/**
 * 저장된 세션이 아직 key 의 세션일 때만 이 브라우저에서 로그아웃한다(scope local).
 * 그 사이 다른 계정으로 로그인했으면 그 세션은 건드리지 않는다. 실패해도 던지지 않는다.
 */
export async function signOutLocalIfCurrent(key: string): Promise<boolean> {
  try {
    const auth = await browserAuth();
    const { data } = await auth.getSession();
    if (identityFromSession(data?.session)?.key !== key) return false;
    await auth.signOut({ scope: 'local' });
    return true;
  } catch {
    return false;
  }
}
