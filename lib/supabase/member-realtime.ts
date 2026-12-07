'use client';

/**
 * member-realtime.ts — 확인 기록(D12)이 가리키는 회원의 실시간 구독 (PICNIC-3353)
 *
 * 채널 JOIN 은 phoenix Push.send → Socket.push 에서 소켓에 쓴다. 소켓이 열려 있지 않으면 JOIN 은 sendBuffer 에
 * 남았다가 연결될 때 나간다. 그 사이 기록을 잃어 removeChannel 을 불러도 이미 쌓인 JOIN 은 지워지지 않아,
 * 권한을 잃은 화면의 구독이 서버에서 열릴 수 있다. 그래서 JOIN 은 다음이 모두 참인 같은 동기 단계에서만 보낸다.
 *  - 기록이 그 회원을 가리키고, 세션의 사용자가 그 회원이다(openMemberRequest).
 *  - 소켓이 이미 연결돼 있다. subscribe() 가 JOIN 을 버퍼 없이 바로 소켓에 쓴다.
 *  - 소켓의 토큰(accessTokenValue)이 그 세션의 토큰이다. subscribe() 가 이 값을 JOIN 에 싣는다.
 * 순서: 먼저 소켓이 연결되기를 기다리고, 연결된 뒤에 JOIN 에 쓸 세션을 읽는다. 기다리는 사이 같은 회원의 토큰이
 * 갱신될 수 있어, 기다리기 전에 읽은 토큰으로 JOIN 하거나 소켓 토큰을 되돌리지 않는다. 소켓이 이미 같은 회원의
 * 더 새로운 토큰(iat 가 큰 토큰)을 갖고 있으면 setAuth 하지 않고 세션을 다시 읽는다.
 * 연결을 기다리는 시간에는 상한(MEMBER_REALTIME_CONNECT_WAIT_MS)을 둔다. 그 안에 구독하지 못하면 멈추고 감시·토큰
 * 감싸기·타이머를 모두 놓는다. 화면을 다시 열 때까지 실시간 갱신은 없다.
 * 구독은 수명 내내 기록을 감시한다. 기록을 잃거나 정리되면 채널을 지우고, 이 모듈이 연결한 소켓에 남은 채널이
 * 없으면 소켓도 닫는다.
 *
 * JOIN 뒤에도 SDK 는 소켓 토큰을 스스로 바꾼다. 하트비트·connect 는 setAuth() → accessToken 콜백(getSession)으로,
 * supabase-js 의 인증 이벤트 처리는 setAuth(token) 으로 새 토큰을 받아 가입한 채널마다 access_token 을 보내고
 * JOIN 페이로드도 바꾼다(재가입에 실린다). 다른 탭의 서버 로그인은 이벤트 없이 쿠키만 바꿀 수 있다.
 * 그래서 회원 채널이 있는 동안 소켓의 setAuth 와 accessToken 콜백을 감싸, 기록과 다른 회원의 토큰이면 SDK 가
 * 보내기 전에 기록을 지운다. 감시가 그 호출 안에서 채널을 지우고, phoenix leave 가 상태를 동기로 leaving 으로
 * 바꿔 SDK 는 그 채널에 토큰을 보내지 않고 다시 가입하지도 않는다.
 */

import type { RealtimeChannel } from '@supabase/supabase-js';
import { decodeJwtClaims } from '@/lib/required-agreement/contract';
import {
  getConfirmedProfileUserId,
  invalidateProfileConfirmation,
  watchProfileConfirmation,
} from './auth-store-profile-confirmation';
import { openMemberRequest, type MemberRequest, type MemberSessionSource } from './member-request';

/** 연결을 기다리며 다시 보는 간격. SDK 는 끊긴 소켓을 스스로 다시 연결한다. */
export const MEMBER_REALTIME_POLL_MS = 250;
/** 연결된 뒤 세션을 읽어 JOIN 을 시도하는 최대 횟수. 세션이 다른 회원이면 그 전에 openMemberRequest 가 끝낸다. */
export const MEMBER_REALTIME_MAX_ATTEMPTS = 3;
/** 닫힌 소켓에 connect() 를 다시 부르기까지 두는 간격. 비용의 상한이다(브라우저 클라이언트의 SDK 재연결 간격도 30초다). */
export const MEMBER_REALTIME_RECONNECT_MS = 30_000;
/** 한 구독이 connect() 를 부르는 최대 횟수. */
export const MEMBER_REALTIME_MAX_CONNECTS = 3;
/**
 * 구독을 시작한 뒤 채널을 구독하기까지 기다리는 상한. connect() 세 번(30초 간격)과 한 간격을 더한 값이다.
 * 이 안에 구독하지 못하면 멈춘다. 화면을 다시 열 때까지 실시간 갱신 없이 동작한다.
 */
export const MEMBER_REALTIME_CONNECT_WAIT_MS = 90_000;

interface RealtimeSocket {
  accessTokenValue: string | null;
  /** SDK 가 새 토큰을 받는 콜백(supabase-js 는 getSession). 없으면 null. */
  accessToken?: (() => Promise<string | null>) | null;
  isConnected(): boolean;
  isConnecting(): boolean;
  /** 닫는 중이다. 이때의 connect() 는 SDK 가 조용히 무시한다. */
  isDisconnecting(): boolean;
  connect(): void;
  disconnect(): unknown;
  setAuth(token?: string | null): Promise<void>;
  getChannels(): unknown[];
}

export interface MemberRealtimeClient extends MemberSessionSource {
  realtime: RealtimeSocket;
  channel(name: string): RealtimeChannel;
  removeChannel(channel: RealtimeChannel): unknown;
}

export interface MemberChannelOptions {
  userId: string;
  /** 채널 이름의 앞부분. 같은 이름의 기존 채널(떠나는 중인 채널 포함)을 SDK 가 돌려주지 않게 번호를 붙인다. */
  topic: string;
  /** 새 채널에 핸들러를 붙여 돌려준다. subscribe() 와 같은 동기 단계에서 부른다. */
  bind(channel: RealtimeChannel): RealtimeChannel;
}

let channelSeq = 0;

// 토큰의 회원(sub)이 기록과 다르면 기록을 지운다. 회원이 없는 토큰(익명 키)은 다른 회원의 신원이 아니라 두고,
// 세션 읽기 실패를 로그아웃으로 보지 않는 openMemberRequest 와 같게 한다.
function rejectOtherMemberToken(token: unknown): void {
  const confirmed = getConfirmedProfileUserId();
  if (!confirmed) return;
  const sub = decodeJwtClaims(token)?.sub;
  if (typeof sub === 'string' && sub.length > 0 && sub !== confirmed) invalidateProfileConfirmation();
}

type AuthGuard = { holders: number; release(): void };
const authGuards = new WeakMap<RealtimeSocket, AuthGuard>();

/** 회원 채널이 있는 동안 소켓의 토큰 변경을 기록과 대조한다. 반환값으로 놓는다(마지막이 놓으면 원래대로). */
function holdAuthGuard(realtime: RealtimeSocket): () => void {
  let guard = authGuards.get(realtime);
  if (!guard) {
    const hadOwnSetAuth = Object.prototype.hasOwnProperty.call(realtime, 'setAuth');
    const originalSetAuth = realtime.setAuth;
    const originalAccessToken = realtime.accessToken;
    // 토큰을 받은 호출(인증 이벤트)은 await 없이 바로 보내므로 원래 함수보다 먼저 대조한다.
    const guardedSetAuth = (token: string | null = null) => {
      if (token) rejectOtherMemberToken(token);
      return originalSetAuth.call(realtime, token);
    };
    // 토큰 없는 호출(하트비트·connect)은 콜백의 답을 받은 뒤 보낸다. 답을 돌려주기 전에 대조한다.
    const guardedAccessToken =
      typeof originalAccessToken === 'function'
        ? async () => {
            const token = await originalAccessToken.call(realtime);
            rejectOtherMemberToken(token);
            return token;
          }
        : null;
    realtime.setAuth = guardedSetAuth;
    if (guardedAccessToken) realtime.accessToken = guardedAccessToken;
    const created: AuthGuard = {
      holders: 0,
      release: () => {
        if (realtime.setAuth === guardedSetAuth) {
          if (hadOwnSetAuth) realtime.setAuth = originalSetAuth;
          else delete (realtime as Partial<RealtimeSocket>).setAuth;
        }
        if (guardedAccessToken && realtime.accessToken === guardedAccessToken) realtime.accessToken = originalAccessToken;
      },
    };
    authGuards.set(realtime, created);
    guard = created;
  }
  const held = guard;
  held.holders += 1;
  let holding = true;
  return () => {
    if (!holding) return;
    holding = false;
    held.holders -= 1;
    if (held.holders === 0) {
      held.release();
      authGuards.delete(realtime);
    }
  };
}

function numericIat(token: unknown): number | null {
  const iat = decodeJwtClaims(token)?.iat;
  return typeof iat === 'number' && isFinite(iat) ? iat : null;
}

// 소켓 토큰이 그 회원(sub)의, 세션 토큰보다 늦게 발급된(iat 가 큰) 토큰인지. 그러면 세션 토큰이 낡은 것이다.
function isNewerTokenOfMember(socketToken: unknown, sessionToken: string, userId: string): boolean {
  if (decodeJwtClaims(socketToken)?.sub !== userId) return false;
  const socketIat = numericIat(socketToken);
  const sessionIat = numericIat(sessionToken);
  return socketIat !== null && sessionIat !== null && socketIat > sessionIat;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/**
 * 확인한 회원의 채널을 구독한다. 반환값으로 멈춘다(여러 번 불러도 된다).
 * 기록을 잃으면 다시 그리기를 기다리지 않고 지우는 호출 안에서 채널을 지운다.
 */
export function openMemberChannel(supabase: MemberRealtimeClient, options: MemberChannelOptions): () => void {
  const { userId, topic, bind } = options;
  const realtime = supabase.realtime;
  const stopper = new AbortController();
  let member: MemberRequest | null = null;
  let channel: RealtimeChannel | null = null;
  let connectedHere = false;
  let connects = 0;
  let lastConnectAt = 0;
  let stopped = false;
  let stopWatch: () => void = () => {};
  let releaseAuthGuard: () => void = () => {};
  let connectDeadline: ReturnType<typeof setTimeout> | null = null;

  const clearConnectDeadline = () => {
    if (connectDeadline === null) return;
    clearTimeout(connectDeadline);
    connectDeadline = null;
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearConnectDeadline();
    stopper.abort();
    stopWatch();
    member?.close();
    member = null;
    if (channel) {
      const leaving = channel;
      channel = null;
      void supabase.removeChannel(leaving);
    } else if (connectedHere && realtime.getChannels().length === 0) {
      // 이 모듈이 연 소켓에 채널이 하나도 없으면 빈 연결을 남기지 않는다.
      void realtime.disconnect();
    }
    // 채널이 leaving 이 된 뒤에 놓는다. 그 뒤의 토큰 변경은 이 채널에 보내지 않는다.
    releaseAuthGuard();
  };

  // 수명 내내 기록을 감시한다. 기록을 잃으면 지우는 호출 안에서 채널까지 지운다.
  // 부를 때 이미 그 회원이 아니면 감시가 stop 을 바로 부른다. 그러면 세션도 읽지 않고 연결도 하지 않는다.
  stopWatch = watchProfileConfirmation(userId, stop);
  if (stopped) return stop;
  // JOIN 전후로 SDK 가 바꾸는 소켓 토큰을 기록과 대조한다. 멈추면 놓는다.
  releaseAuthGuard = holdAuthGuard(realtime);
  // 연결 대기의 상한. 구독하면 지운다.
  connectDeadline = setTimeout(() => {
    connectDeadline = null;
    if (!channel) stop();
  }, MEMBER_REALTIME_CONNECT_WAIT_MS);

  // 소켓이 완전히 닫혀 있을 때만 connect() 를 부른다. SDK 는 연결 중·닫는 중·연결됨이면 connect() 를 조용히 무시한다.
  // 닫는 중에 부른 것을 한 번으로 세면 닫힌 뒤 아무도 다시 연결하지 않는다(정상 종료 뒤에는 SDK 가 재연결하지 않는다).
  // 비정상으로 닫힌 소켓은 SDK 가 스스로 다시 연결한다. 그동안의 connect() 는 아무 일도 하지 않으면서 부를 때마다
  // 연결 핸들러를 더하고 세션을 읽는다. 그래서 다시 부르는 간격과 횟수를 제한한다.
  const connectIfClosed = () => {
    if (realtime.isConnected() || realtime.isConnecting() || realtime.isDisconnecting()) return;
    if (connects >= MEMBER_REALTIME_MAX_CONNECTS) return;
    // 시계가 뒤로 가면(음수) 간격이 지난 것으로 본다. 그 차이만큼 더 기다리지 않는다.
    const now = Date.now();
    const sinceLast = now - lastConnectAt;
    if (connects > 0 && sinceLast >= 0 && sinceLast < MEMBER_REALTIME_RECONNECT_MS) return;
    connects += 1;
    lastConnectAt = now;
    connectedHere = true;
    try {
      realtime.connect();
    } catch {
      // 연결을 시작하지 못하면 구독 없이 둔다. 화면은 실시간 갱신 없이도 동작한다.
    }
  };

  const run = async () => {
    for (let attempt = 0; attempt < MEMBER_REALTIME_MAX_ATTEMPTS; attempt += 1) {
      // 1단계: 소켓이 연결되기를 기다린다. 이때는 세션을 읽지 않는다.
      connectIfClosed();
      while (!realtime.isConnected()) {
        await wait(MEMBER_REALTIME_POLL_MS, stopper.signal);
        if (stopper.signal.aborted) return;
        connectIfClosed();
      }
      if (stopper.signal.aborted) return;

      // 2단계: 연결된 뒤에 JOIN 에 쓸 세션을 읽는다. 멈추면 세션의 답을 기다리지 않고 끝난다.
      const request = await openMemberRequest(supabase, userId, { outer: stopper.signal });
      if (stopper.signal.aborted) {
        request?.close();
        return;
      }
      if (!request) {
        // 세션이 그 회원이 아니거나(기록은 openMemberRequest 가 지운다) 세션을 읽지 못했다. 구독하지 않는다.
        stop();
        return;
      }
      member = request;

      const socketToken = realtime.accessTokenValue;
      // 소켓이 같은 회원의 더 새로운 토큰을 갖고 있으면 낡은 세션 토큰으로 되돌리지 않는다. 세션을 다시 읽는다.
      if (socketToken !== request.accessToken && !isNewerTokenOfMember(socketToken, request.accessToken, userId)) {
        try {
          await realtime.setAuth(request.accessToken);
        } catch {
          // 아래 동기 확인이 토큰을 다시 본다.
        }
        if (stopper.signal.aborted) return;
      }

      // 확인과 JOIN 사이에 다른 일이 끼지 않게 한 동기 단계에서 한다.
      if (!request.signal.aborted && realtime.isConnected() && realtime.accessTokenValue === request.accessToken) {
        channelSeq += 1;
        channel = bind(supabase.channel(`${topic}:${channelSeq}`));
        channel.subscribe();
        clearConnectDeadline();
        // 가입한 채널은 수명 감시와 토큰 감싸기가 지킨다. 이번 시도의 요청은 닫는다.
        request.close();
        member = null;
        return;
      }

      // 그사이 연결이 끊겼거나 토큰이 맞지 않는다. 한 간격 뒤 연결부터 다시 확인하고 세션을 다시 읽는다.
      request.close();
      member = null;
      await wait(MEMBER_REALTIME_POLL_MS, stopper.signal);
      if (stopper.signal.aborted) return;
    }
    // 계속 맞지 않으면 구독 없이 둔다. 화면은 실시간 갱신 없이도 동작한다.
    stop();
  };

  void run();
  return stop;
}
