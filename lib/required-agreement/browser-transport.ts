'use client';

/**
 * 필수 약관 동의 RPC 의 브라우저 전송 (PICNIC-3353).
 *
 * 브라우저 클라이언트는 Authorization 이 없을 때만 자기 세션 토큰을 붙인다. 명시 헤더로
 * 요청을 화면이 확인한 신원의 토큰에 고정해, 다른 탭에서 계정이 바뀌어도 이전 계정의
 * 토큰과 새 계정의 요청이 섞이지 않게 한다. service_role 은 쓰지 않는다.
 *
 * 요청마다 시간 제한이 있다(조회 10초, 제출 15초). 넘으면 요청을 중단하고 code 없는 오류로
 * 끝낸다. client.ts 가 이를 조회는 UNAVAILABLE, 제출은 OUTCOME_UNKNOWN 으로 분류한다.
 */
import type { AgreementRpcTransport } from './client';
import { REQUIRED_AGREEMENT_SUBMIT_RPC } from './contract';

type RpcResult = { data: unknown; error: unknown };
type RpcBuilder = PromiseLike<RpcResult> & {
  abortSignal(signal: AbortSignal): RpcBuilder;
  setHeader(name: string, value: string): RpcBuilder;
};

export const STATUS_RPC_DEADLINE_MS = 10_000;
export const SUBMIT_RPC_DEADLINE_MS = 15_000;

/** 시간 초과 결과. postgrest-js 가 중단된 요청에 돌려주는 것과 같은 모양이다(code 없음). */
const TIMED_OUT: RpcResult = {
  data: null,
  error: { message: 'AbortError: required agreement request timed out', details: '', hint: '', code: '' },
};

export const browserAgreementTransport: AgreementRpcTransport = {
  async rpc(name, params, accessToken) {
    const controller = new AbortController();
    const deadline = name === REQUIRED_AGREEMENT_SUBMIT_RPC ? SUBMIT_RPC_DEADLINE_MS : STATUS_RPC_DEADLINE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // SDK 는 fetch 전에 세션 잠금을 기다리며 그동안 신호를 보지 않는다. 신호와 별도로 시한에 끝낸다.
    const timedOut = new Promise<RpcResult>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(TIMED_OUT);
      }, deadline);
    });
    try {
      const request = (async () => {
        // 사전 렌더링에서 브라우저 클라이언트를 만들지 않도록 호출 시점에 불러온다.
        const { createBrowserSupabaseClient } = await import('@/lib/supabase/client');
        const client = createBrowserSupabaseClient() as unknown as {
          rpc(fn: string, args: Record<string, unknown>): RpcBuilder;
        };
        return client
          .rpc(name, params)
          .abortSignal(controller.signal)
          .setHeader('Authorization', `Bearer ${accessToken}`);
      })();
      return await Promise.race([request, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  },
};
