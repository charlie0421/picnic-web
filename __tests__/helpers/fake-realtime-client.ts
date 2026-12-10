/**
 * openMemberChannel(lib/supabase/member-realtime.ts)을 시험하는 가짜 브라우저 클라이언트.
 *
 * 실제 SDK 처럼 connect() 는 연결 중 상태만 만들고, open() 을 불러야 연결된다. 연결 중·닫는 중·연결됨이면
 * connect() 는 아무 일도 하지 않는다(RealtimeClient.connect 의 첫 조건). subscribe() 는 부른 순간의
 * 연결 상태와 소켓 토큰을 기록한다(실제 subscribe 는 그 순간 JOIN 을 소켓에 쓰거나 버퍼에 넣는다).
 * setAuth 는 RealtimeClient._performAuth 처럼 토큰을 받으면 await 없이, 받지 않으면 accessToken 콜백(세션)의
 * 답으로 소켓 토큰을 바꾸고, 가입한 채널에 access_token 을 보낸다(pushes 에 남긴다). removeChannel 은
 * phoenix leave 처럼 채널 상태를 동기로 leaving 으로 바꾼다.
 */
import { vi } from 'vitest';

export type FakeChannel = {
  name: string;
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  state: 'closed' | 'joining' | 'joined' | 'leaving';
  /** 가입한 채널에 보낸 access_token 들. */
  pushes: { event: 'access_token'; token: string | null }[];
  /** subscribe() 를 부른 순간 소켓이 연결돼 있었는지. */
  joinedConnected?: boolean;
  /** subscribe() 를 부른 순간의 소켓 토큰(JOIN 에 실리는 값). */
  joinedToken?: string | null;
};

export function createFakeRealtimeClient(options: {
  sessionUser: () => string | null;
  /** 세션 토큰. 기본은 `token-<id>`. */
  tokenFor?: (id: string) => string;
}) {
  const tokenFor = options.tokenFor ?? ((id: string) => `token-${id}`);
  const state = { connected: false, connecting: false, closing: false, token: null as string | null };
  const channels: FakeChannel[] = [];
  const sessionToken = () => {
    const id = options.sessionUser();
    return id ? tokenFor(id) : null;
  };
  const realtime = {
    get accessTokenValue() {
      return state.token;
    },
    set accessTokenValue(value: string | null) {
      state.token = value;
    },
    // supabase-js 의 _getAccessToken 처럼 세션이 없으면 익명 키를 준다.
    accessToken: vi.fn(async () => sessionToken() ?? 'anon-key') as (() => Promise<string | null>) | null,
    isConnected: vi.fn(() => state.connected),
    isConnecting: vi.fn(() => state.connecting),
    isDisconnecting: vi.fn(() => state.closing),
    connect: vi.fn(() => {
      if (state.connected || state.connecting || state.closing) return;
      state.connecting = true;
    }),
    disconnect: vi.fn(async () => {
      state.connected = false;
      state.connecting = false;
      state.closing = false;
    }),
    setAuth: undefined as unknown as ReturnType<typeof vi.fn>,
    getChannels: vi.fn(() => channels),
  };
  const setAuth = vi.fn(async (token: string | null = null) => {
    const next = token ? token : await realtime.accessToken!();
    if (state.token === next) return;
    state.token = next;
    channels.forEach((channel) => {
      if (channel.state === 'joined') channel.pushes.push({ event: 'access_token', token: next });
    });
  });
  realtime.setAuth = setAuth;
  const client = {
    auth: {
      getSession: vi.fn(async () => {
        const id = options.sessionUser();
        return { data: { session: id ? { user: { id }, access_token: tokenFor(id) } : null } };
      }),
    },
    realtime,
    channel: vi.fn((name: string) => {
      const channel: FakeChannel = {
        name,
        state: 'closed',
        pushes: [],
        on: vi.fn(() => channel),
        subscribe: vi.fn(() => {
          channel.joinedConnected = state.connected;
          channel.joinedToken = state.token;
          channel.state = state.connected ? 'joined' : 'joining';
          return channel;
        }),
      };
      channels.push(channel);
      return channel;
    }),
    removeChannel: vi.fn(async (channel: FakeChannel) => {
      channel.state = 'leaving';
      const index = channels.indexOf(channel);
      if (index >= 0) channels.splice(index, 1);
      return 'ok';
    }),
  };
  /** 소켓 연결을 끝낸다. */
  const open = () => {
    state.connecting = false;
    state.connected = true;
  };
  /** 소켓을 닫는 중으로 만든다(브라우저 WebSocket 의 CLOSING). finishClose() 를 불러야 닫힌다. */
  const beginClose = () => {
    state.connected = false;
    state.connecting = false;
    state.closing = true;
  };
  const finishClose = () => {
    state.closing = false;
  };
  return { client, state, channels, open, beginClose, finishClose, setAuth };
}

/**
 * sub 를 담은 서명 없는 JWT 모양의 토큰. 토큰의 회원을 읽는 대조를 시험할 때 쓴다.
 * iat 를 주면 발급 시각(초)으로 싣는다. 같은 회원의 새 토큰인지 비교하는 시험에 쓴다.
 */
export function fakeJwt(sub: string, version = 1, iat?: number): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const claims = iat === undefined ? { sub, v: version } : { sub, v: version, iat };
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.sig`;
}
