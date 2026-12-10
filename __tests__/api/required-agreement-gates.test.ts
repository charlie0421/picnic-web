// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * PICNIC-3353 회원 API 동의 판정(D6).
 * 인증·탈퇴 확인 뒤, 업무 조회·쓰기·외부 호출 전에 사용자 세션 클라이언트로 상태를 읽는다.
 * 동의 전에는 부수 효과가 0번이어야 한다.
 */
type Agreement = 'agreed' | 'required' | 'unavailable';

const h = vi.hoisted(() => {
  const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const AT = '2026-12-01T09:00:00.000Z';
  const s = {
    user: USER as string | null,
    withdrawn: false,
    agreement: 'agreed' as 'agreed' | 'required' | 'unavailable',
    statusCalls: 0,
    business: [] as string[],
  };
  // 판정 전에 허용되는 조회: 결제 시작 권한 확인(canStartPortOnePayment)의 관리자·탈퇴 조회.
  const ALLOWED = new Set(['user_profiles.select(is_admin)']);
  const record = (call: string) => {
    if (!ALLOWED.has(call)) s.business.push(call);
  };

  function agreementReply() {
    if (s.agreement === 'unavailable') return { data: null, error: { code: '40001', message: 'raw db text' } };
    const agreed = s.agreement === 'agreed';
    return { data: { user_id: s.user, agreed, terms: AT, privacy: agreed ? AT : null }, error: null };
  }

  function rowFor(table: string) {
    if (table === 'user_profiles') {
      return s.withdrawn ? null : { id: s.user, email: 'm@example.com', nickname: 'm', avatar_url: null, star_candy: 1,
        star_candy_bonus: 0, is_admin: true, is_super_admin: false, deleted_at: null };
    }
    if (table === 'vote') return { partner: null };
    if (table === 'products') {
      return { id: 'STAR100', product_name: 'Star', web_price_usd: 1, web_price_krw: 1400, star_candy: 100 };
    }
    return { id: 1 };
  }

  function query(table: string) {
    const result = () => ({ data: rowFor(table), error: null });
    const b: Record<string, unknown> = {};
    for (const m of ['eq', 'is', 'gt', 'or', 'not', 'in', 'order', 'limit', 'match']) b[m] = () => b;
    b.select = (cols: unknown = '*') => {
      record(`${table}.select(${String(cols).replace(/\s+/g, '')})`);
      return b;
    };
    for (const op of ['insert', 'update', 'upsert', 'delete']) {
      b[op] = () => {
        record(`${table}.${op}`);
        return b;
      };
    }
    b.single = async () => result();
    b.maybeSingle = async () => result();
    b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject);
    return b;
  }

  // 요청을 인증한 사용자 세션(쿠키) 클라이언트.
  const client = {
    auth: {
      getUser: async () =>
        s.user
          ? { data: { user: { id: s.user, identities: [], user_metadata: {} } }, error: null }
          : { data: { user: null }, error: { status: 401, message: 'no session' } },
    },
    rpc: async (name: string) => {
      if (name === 'get_required_agreement_status') {
        s.statusCalls += 1;
        return agreementReply();
      }
      record(`rpc.${name}`);
      return { data: null, error: { message: 'business rpc' } };
    },
    from: (table: string) => query(table),
    functions: {
      invoke: async (name: string) => {
        record(`invoke.${name}`);
        return { data: {}, error: null };
      },
    },
    storage: {
      from: () => ({
        upload: async () => {
          record('storage.upload');
          return { error: null };
        },
        getPublicUrl: () => ({ data: { publicUrl: 'https://x/y' } }),
      }),
    },
  };

  // 관리자 키 클라이언트. 동의 RPC 가 여기로 오면 업무 호출로 기록되어 테스트가 실패한다.
  const serviceClient = {
    rpc: async (name: string) => {
      record(`service.rpc.${name}`);
      return { data: null, error: { message: 'service rpc' } };
    },
    storage: {
      from: () => ({
        createSignedUrl: async () => {
          record('service.storage.sign');
          return { data: { signedUrl: 'https://signed' }, error: null };
        },
      }),
    },
  };

  vi.stubEnv('SUPABASE_URL', 'https://supabase.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  vi.stubEnv('S3_BUCKET', 'bucket-test');
  vi.stubEnv('AWS_REGION', 'ap-northeast-2');

  return { USER, s, record, client, serviceClient };
});

vi.mock('@/lib/supabase/server', () => ({
  getServerUser: async () => (h.s.user ? { id: h.s.user } : null),
  isWithdrawnUser: async () => h.s.withdrawn,
  createSupabaseServerClient: async () => h.client,
  createServerSupabaseClient: async () => h.client,
  createServerSupabaseClientWithCookies: async () => h.client,
}));
vi.mock('@supabase/supabase-js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@supabase/supabase-js')>()),
  createClient: () => h.serviceClient,
}));
vi.mock('@/lib/payment/availability', () => ({
  PORTONE_WEB_PAYMENT_ENABLED: false,
  PORTONE_HOSTED_CHECKOUT_ENABLED: true,
  PORTONE_SELECTABLE: true,
  resolvePaymentMethod: (m: string) => m,
}));
vi.mock('@/lib/payment/server-order-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/payment/server-order-repository')>()),
  createServerOrder: async () => {
    h.record('createServerOrder');
    return { ok: true };
  },
}));
vi.mock('@/lib/payment/portone-hosted/runtime', () => ({
  createPortOneHostedDependencies: () => {
    h.record('hosted.deps');
    return {
      availability: {
        isOpen: async () => {
          h.record('hosted.isOpen');
          return true;
        },
      },
    };
  },
}));
vi.mock('@/lib/payment/portone-hosted/service', () => {
  const step = (name: string) => async (_deps: unknown, input: { orderId: string }) => {
    h.record(`hosted.${name}`);
    return { state: 'PENDING', orderId: input.orderId };
  };
  return {
    checkoutPortOneHosted: step('checkout'),
    confirmPortOneHosted: step('confirm'),
    lookupPortOneHosted: step('lookup'),
    getPortOneHostedStatus: step('status'),
  };
});
vi.mock('@/lib/payment/portone-hosted/reviewer', () => ({
  reviewerSession: async () => (h.s.user && !h.s.withdrawn ? { id: h.s.user, session: h.client } : null),
  reviewLoginEmail: () => null,
  hasActiveReviewerProfile: async () => true,
}));
vi.mock('@/lib/payment/portone-hosted/config', () => ({
  readPortOneHostedChannels: () => ({
    reviewCard: () => {
      h.record('review.channel');
      return { store_id: 'store', channelKey: 'key' };
    },
  }),
}));
vi.mock('@aws-sdk/s3-presigned-post', () => ({
  createPresignedPost: async () => {
    h.record('s3.presign');
    return { url: 'https://s3', fields: {} };
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { url });
  },
}));

const ORIGIN = 'https://www.picnic.fan';
const ORDER = '22222222-2222-4222-8222-222222222222';
const CONFIRM = JSON.stringify({
  paymentId: 'web_33333333-3333-4333-8333-333333333333',
  txId: 'tx-hosted',
  paymentToken: 'private-token',
  continuation: 'v1.1.abc',
});
const orderParams = () => ({ params: Promise.resolve({ orderId: ORDER }) });

function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const sameOrigin = { origin: ORIGIN, 'sec-fetch-site': 'same-origin' };
const get = (path: string) => new NextRequest(`${ORIGIN}${path}`);

function qnaRequest() {
  const form = new FormData();
  form.set('thread_id', '1');
  form.set('content', 'hello');
  return new Request(`${ORIGIN}/api/qna/messages`, { method: 'POST', body: form });
}

type RouteCase = {
  name: string;
  call: () => Promise<Response>;
  unauthorized: number;
  withdrawn: number;
  /** agreed 일 때 판정 뒤 업무가 이어지는지(기존 동작) 확인한다. */
  agreed?: (res: Response, body: Record<string, unknown>) => void;
};

const memberRoutes: RouteCase[] = [
  {
    name: 'POST /api/vote/submit',
    call: async () =>
      (await import('@/app/api/vote/submit/route')).POST(
        postJson('/api/vote/submit', { vote_id: 1, vote_item_id: 2, amount: 1, request_id: '44444444-4444-4444-8444-444444444444' }),
      ),
    unauthorized: 401,
    withdrawn: 403,
    agreed: (res) => {
      expect(res.status).toBe(200);
      expect(h.s.business).toContain('invoke.voting-v2');
    },
  },
  {
    name: 'GET /api/user/wallet',
    call: async () => (await import('@/app/api/user/wallet/route')).GET(),
    unauthorized: 401,
    withdrawn: 403,
    agreed: () => expect(h.s.business).toContain('rpc.get_wallet_summary'),
  },
  {
    name: 'GET /api/user/wallet/expiring-bonus',
    call: async () => (await import('@/app/api/user/wallet/expiring-bonus/route')).GET(),
    unauthorized: 401,
    withdrawn: 403,
    agreed: () => expect(h.s.business).toContain('invoke.expiring-bonus'),
  },
  {
    name: 'GET /api/user/wallet/history',
    call: async () => (await import('@/app/api/user/wallet/history/route')).GET(get('/api/user/wallet/history?currency=STAR_CANDY')),
    unauthorized: 401,
    withdrawn: 403,
    agreed: () => expect(h.s.business).toContain('rpc.get_currency_history'),
  },
  {
    name: 'GET /api/user/profile',
    call: async () => (await import('@/app/api/user/profile/route')).GET(get('/api/user/profile')),
    unauthorized: 401,
    withdrawn: 403,
    agreed: (res, body) => {
      expect(res.status).toBe(200);
      expect((body.user as { id: string }).id).toBe(h.USER);
    },
  },
  {
    name: 'POST /api/payment/orders',
    call: async () =>
      (await import('@/app/api/payment/orders/route')).POST(
        postJson(
          '/api/payment/orders',
          { productId: 'STAR100', provider: 'portone', billingCountry: 'KR',
            requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', acceptedPolicyVersion: 'policy-v1' },
          sameOrigin,
        ),
      ),
    unauthorized: 401,
    withdrawn: 403,
    agreed: (res) => {
      expect(res.status).toBe(200);
      expect(h.s.business).toEqual(['createServerOrder']);
    },
  },
  {
    name: 'POST /api/payment/orders/[orderId]/portone/hosted/checkout',
    call: async () =>
      (await import('@/app/api/payment/orders/[orderId]/portone/hosted/checkout/route')).POST(
        postJson(`/api/payment/orders/${ORDER}/portone/hosted/checkout`, '{}', sameOrigin),
        orderParams(),
      ),
    unauthorized: 401,
    withdrawn: 409,
    agreed: () => expect(h.s.business).toEqual(['hosted.deps', 'hosted.checkout']),
  },
  {
    name: 'POST /api/payment/paypal/create-order',
    call: async () =>
      (await import('@/app/api/payment/paypal/create-order/route')).POST(
        postJson('/api/payment/paypal/create-order', { productId: 'STAR100' }),
      ),
    unauthorized: 401,
    withdrawn: 403,
    agreed: () => {
      expect(h.s.business[0]).toMatch(/^products\.select/);
      expect(h.s.business).toContain('fetch');
    },
  },
  {
    name: 'POST /api/payment/portone/confirm',
    call: async () =>
      (await import('@/app/api/payment/portone/confirm/route')).POST(
        postJson('/api/payment/portone/confirm', { paymentId: 'pay_1', totalAmount: 100 }),
      ),
    unauthorized: 401,
    withdrawn: 403,
    // 이 경로는 꺼져 있다(PORTONE_WEB_PAYMENT_ENABLED=false). 동의한 회원은 기존처럼 꺼짐 응답을 받는다.
    agreed: (res, body) => {
      expect(res.status).toBe(403);
      expect(body.reason).toBe('portone_disabled');
    },
  },
  {
    name: 'POST /api/storage/signed-url',
    call: async () =>
      (await import('@/app/api/storage/signed-url/route')).POST(
        postJson('/api/storage/signed-url', { bucket: 'avatars', path: 'a.png' }),
      ),
    unauthorized: 401,
    withdrawn: 403,
    agreed: (res) => {
      expect(res.status).toBe(200);
      expect(h.s.business).toEqual(['service.storage.sign']);
    },
  },
  {
    name: 'POST /api/uploads/presign',
    call: async () =>
      (await import('@/app/api/uploads/presign/route')).POST(postJson('/api/uploads/presign', { contentType: 'image/png' })),
    unauthorized: 401,
    withdrawn: 403,
    agreed: (res) => {
      expect(res.status).toBe(200);
      expect(h.s.business).toEqual(['s3.presign']);
    },
  },
  {
    name: 'POST /api/qna/messages',
    call: async () => (await import('@/app/api/qna/messages/route')).POST(qnaRequest()),
    unauthorized: 401,
    withdrawn: 403,
    agreed: () => expect(h.s.business).toContain('qna_messages.insert'),
  },
];

const fetchMock = vi.fn(async () => {
  h.record('fetch');
  return new Response(JSON.stringify({ access_token: 't', id: 'ORDER-1' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
});

beforeEach(() => {
  h.s.user = h.USER;
  h.s.withdrawn = false;
  h.s.agreement = 'agreed';
  h.s.statusCalls = 0;
  h.s.business = [];
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function bodyOf(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.clone().json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

describe.each(memberRoutes)('$name', (route) => {
  it('동의 전(required): 403 REQUIRED_AGREEMENT, 업무 호출 0번', async () => {
    h.s.agreement = 'required';
    const res = await route.call();
    const body = await bodyOf(res);
    expect(res.status).toBe(403);
    expect(body.code).toBe('REQUIRED_AGREEMENT');
    expect(body.success).toBe(false);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('location')).toBeNull();
    expect(h.s.statusCalls).toBe(1);
    expect(h.s.business).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('상태 조회 실패(unavailable): 503, Retry-After 5, 업무 호출 0번', async () => {
    h.s.agreement = 'unavailable';
    const res = await route.call();
    const body = await bodyOf(res);
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(body.code).toBe('REQUIRED_AGREEMENT_UNAVAILABLE');
    expect(body.retryable).toBe(true);
    expect(JSON.stringify(body)).not.toContain('raw db text');
    expect(h.s.business).toEqual([]);
  });

  it('동의 완료(agreed): 판정을 한 번 통과하고 기존 처리를 이어 간다', async () => {
    const res = await route.call();
    const body = await bodyOf(res);
    expect(h.s.statusCalls).toBe(1);
    expect(body.code).not.toBe('REQUIRED_AGREEMENT');
    expect(res.status).not.toBe(503);
    route.agreed?.(res, body);
  });

  it('인증 실패는 상태 RPC 전에 끝난다', async () => {
    h.s.user = null;
    const res = await route.call();
    expect(res.status).toBe(route.unauthorized);
    expect(h.s.statusCalls).toBe(0);
    expect(h.s.business).toEqual([]);
  });

  it('탈퇴 회원은 상태 RPC 전에 끝난다', async () => {
    h.s.withdrawn = true;
    h.s.agreement = 'required';
    const res = await route.call();
    expect(res.status).toBe(route.withdrawn);
    expect(h.s.statusCalls).toBe(0);
    expect(h.s.business).toEqual([]);
  });
});

describe('결제 정산 구간은 막지 않는다', () => {
  it.each([
    ['confirm', CONFIRM, 'hosted.confirm'],
    ['lookup', '{}', 'hosted.lookup'],
  ] as const)('PortOne hosted %s: 동의 전에도 상태 RPC 없이 진행', async (action, body, step) => {
    h.s.agreement = 'required';
    const mod = await import(`@/app/api/payment/orders/[orderId]/portone/hosted/${action}/route`);
    const res = await mod.POST(postJson(`/api/payment/orders/${ORDER}/portone/hosted/${action}`, body, sameOrigin), orderParams());
    expect(res.status).toBe(200);
    expect(h.s.statusCalls).toBe(0);
    expect(h.s.business).toContain(step);
  });

  it('PortOne hosted status: 동의 전에도 상태 RPC 없이 진행', async () => {
    h.s.agreement = 'required';
    const { GET } = await import('@/app/api/payment/orders/[orderId]/portone/hosted/status/route');
    const res = await GET(new NextRequest(`${ORIGIN}/api/payment/orders/${ORDER}/portone/hosted/status`, { headers: sameOrigin }), orderParams());
    expect(res.status).toBe(200);
    expect(h.s.statusCalls).toBe(0);
  });

  it('PayPal capture-order: 동의 전에도 상태 RPC 를 부르지 않는다', async () => {
    h.s.agreement = 'required';
    const { POST } = await import('@/app/api/payment/paypal/capture-order/route');
    await POST(postJson('/api/payment/paypal/capture-order', { orderID: 'ORDER-1' }));
    expect(h.s.statusCalls).toBe(0);
  });
});

describe('서버 액션 createQnaThreadAction', () => {
  const form = () => {
    const f = new FormData();
    f.set('title', 'question');
    f.set('content', 'hello');
    f.set('lang', 'ko');
    f.set('category_code', 'GENERAL');
    return f;
  };
  const run = async () => (await import('@/app/actions/qna')).createQnaThreadAction({ error: null }, form());

  it.each([
    ['required', 'REQUIRED_AGREEMENT'],
    ['unavailable', 'REQUIRED_AGREEMENT_UNAVAILABLE'],
  ] as const)('%s: 기존 실패 형식 { error } 에 code 를 싣고 쓰기 0번', async (agreement, code) => {
    h.s.agreement = agreement as Agreement;
    const result = await run();
    expect(result).toEqual({ error: expect.any(String), code });
    expect(h.s.statusCalls).toBe(1);
    expect(h.s.business).toEqual([]);
  });

  it('agreed: 기존대로 스레드를 만들고 리디렉션한다', async () => {
    await expect(run()).rejects.toMatchObject({ message: 'NEXT_REDIRECT' });
    expect(h.s.statusCalls).toBe(1);
    expect(h.s.business).toContain('qna_threads.insert');
  });

  it('인증 실패·탈퇴 회원은 상태 RPC 전에 끝난다', async () => {
    h.s.user = null;
    expect(await run()).toEqual({ error: 'User not authenticated.' });
    h.s.user = h.USER;
    h.s.withdrawn = true;
    expect(await run()).toEqual({ error: 'A member who has unsubscribed.' });
    expect(h.s.statusCalls).toBe(0);
    expect(h.s.business).toEqual([]);
  });
});

describe('서버 액션 openReviewWindow', () => {
  const run = async () => (await import('@/lib/payment/portone-hosted/review-window')).openReviewWindow('STAR100', 1400);

  it.each([
    ['required', 'REQUIRED_AGREEMENT'],
    ['unavailable', 'REQUIRED_AGREEMENT_UNAVAILABLE'],
  ] as const)('%s: code 를 돌려주고 결제창 설정·상품 조회 0번', async (agreement, code) => {
    h.s.agreement = agreement as Agreement;
    expect(await run()).toEqual({ error: expect.any(String), code });
    expect(h.s.statusCalls).toBe(1);
    expect(h.s.business).toEqual([]);
  });

  it('agreed: 기존대로 결제창 설정을 돌려준다', async () => {
    expect(await run()).toMatchObject({ storeId: 'store', channelKey: 'key', totalAmount: 1400, orderName: 'Star' });
    expect(h.s.statusCalls).toBe(1);
  });

  it('심사 세션이 없으면 상태 RPC 전에 null', async () => {
    h.s.user = null;
    expect(await run()).toBeNull();
    expect(h.s.statusCalls).toBe(0);
  });
});
