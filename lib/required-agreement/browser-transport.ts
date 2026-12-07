'use client';

/**
 * 필수 약관 동의 RPC 의 브라우저 전송 (PICNIC-3353).
 *
 * 브라우저 클라이언트는 Authorization 이 없을 때만 자기 세션 토큰을 붙인다. 명시 헤더로
 * 요청을 화면이 확인한 신원의 토큰에 고정해, 다른 탭에서 계정이 바뀌어도 이전 계정의
 * 토큰과 새 계정의 요청이 섞이지 않게 한다. service_role 은 쓰지 않는다.
 */
import type { AgreementRpcTransport } from './client';

type RpcResult = { data: unknown; error: unknown };
type HeaderBuilder = PromiseLike<RpcResult> & {
  setHeader(name: string, value: string): PromiseLike<RpcResult>;
};

export const browserAgreementTransport: AgreementRpcTransport = {
  async rpc(name, params, accessToken) {
    // 사전 렌더링에서 브라우저 클라이언트를 만들지 않도록 호출 시점에 불러온다.
    const { createBrowserSupabaseClient } = await import('@/lib/supabase/client');
    const client = createBrowserSupabaseClient() as unknown as {
      rpc(fn: string, args: Record<string, unknown>): HeaderBuilder;
    };
    return client.rpc(name, params).setHeader('Authorization', `Bearer ${accessToken}`);
  },
};
