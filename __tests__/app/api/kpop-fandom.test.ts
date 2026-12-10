import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/kpop-chart/fandom/route';
const session = vi.hoisted(() => vi.fn());
const getUser = vi.hoisted(() => vi.fn());
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
    createSupabaseServerClient: async () => ({ auth: { getSession: session, getUser }, rpc }),
}));
const VIEWER = '00000000-0000-4000-8000-0000000000aa';
const AGREED_AT = '2026-12-01T09:00:00.000Z';
/** 로그인한 회원과 동의 상태 RPC 의 답. */
function signedIn(agreement: 'agreed' | 'required' | 'unavailable') {
    getUser.mockResolvedValue({ data: { user: { id: VIEWER } }, error: null });
    session.mockResolvedValue({ data: { session: { access_token: 'viewer' } } });
    rpc.mockImplementation(async () =>
        agreement === 'unavailable'
            ? { data: null, error: { code: '40001', message: 'retry' } }
            : {
                  data: {
                      user_id: VIEWER,
                      agreed: agreement === 'agreed',
                      terms: AGREED_AT,
                      privacy: agreement === 'agreed' ? AGREED_AT : null,
                  },
                  error: null,
              },
    );
}
function request(q: string) {
    return GET(new NextRequest('http://localhost/api/kpop-chart/fandom?' + q));
}
beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost:54321');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'public');
    vi.stubEnv('KPOP_CHART_PREVIEW_DATA', '');
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});
describe('fandom report API', () => {
    it('calls catalog anonymously and drops additional fields', async () => {
        const upstream = vi.fn(async () =>
            Response.json([{ entity: 'artist', name: { ko: '린' }, id: '31', user_id: 'private' }]),
        );
        vi.stubGlobal('fetch', upstream);
        const r = await request('q=Rin');
        expect(await r.json()).toEqual([
            { entity: 'artist', name: { ko: '린' }, id: '31', group_name: null },
        ]);
        expect(session).not.toHaveBeenCalled();
        expect(r.headers.get('cache-control')).toContain('no-store');
    });
    it('requires a signed-in account before listing campaigns', async () => {
        getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthSessionMissingError', status: 400 } });
        session.mockResolvedValue({ data: { session: null } });
        const upstream = vi.fn();
        vi.stubGlobal('fetch', upstream);
        expect((await request('campaigns=1&entity=group&id=11')).status).toBe(403);
        expect(upstream).not.toHaveBeenCalled();
    });
    it('forwards the caller token and strips admin-only fields', async () => {
        signedIn('agreed');
        const upstream = vi.fn(async () =>
            Response.json({
                status: 'ready',
                top_contributors: [{ user_id: 'private' }],
                subject: { entity: 'group', id: '11', name: { en: 'Group' } },
            }),
        );
        vi.stubGlobal('fetch', upstream);
        const r = await request(
            'entity=group&id=11&scope=campaign&campaign=00000000-0000-4000-8000-000000000011',
        );
        expect(upstream).toHaveBeenCalledWith(
            expect.any(URL),
            expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer viewer' }) }),
        );
        expect(await r.json()).not.toHaveProperty('top_contributors');
    });
    it('withholds monetary measures in anonymous reports and synthetic previews', async () => {
        const money = [{ currency: 'USD', amount: '1234.56' }];
        const paid = { status: 'available', value: 54321 };
        vi.stubGlobal(
            'fetch',
            vi.fn(async () =>
                Response.json({
                    status: 'ready',
                    metrics: { paid_units: paid },
                    net_amounts: money,
                    markets: [{ country: 'ID', paid_units: paid, net_amounts: money }],
                }),
            ),
        );
        for (const mode of ['', 'synthetic']) {
            vi.stubEnv('KPOP_CHART_PREVIEW_DATA', mode);
            const r = await request('id=65&entity=group&country=ID');
            const json = await r.json();
            expect(json.net_amounts).toEqual([]);
            expect(json.metrics.paid_units).toEqual({ status: 'unavailable', value: null });
            expect(json.markets[0].net_amounts).toEqual([]);
            expect(json.markets[0].paid_units.value).toBeNull();
        }
    });
    it('uses the live API on production even when a preview flag leaked into its configuration', async () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('KPOP_CHART_PREVIEW_DATA', 'synthetic');
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => Response.json([])),
        );
        const r = await request('q=Rin');
        expect(await r.json()).toEqual([]);
        expect(r.headers.has('x-picnic-data')).toBe(false);
    });
    it('requires explicit sample configuration and never fills an upstream failure', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(null, { status: 500 })),
        );
        expect((await request('q=Rin')).status).toBe(503);
        vi.stubEnv('KPOP_CHART_PREVIEW_DATA', 'synthetic');
        const sample = await request('q=Rin');
        expect(sample.headers.get('x-picnic-data')).toBe('synthetic');
        expect(sample.status).toBe(200);
    });
});

// PICNIC-3353: 캠페인 분기는 회원 세션으로 비공개 캠페인 자료를 받는다. 필수 동의 전에는 내주지 않는다.
describe('fandom report API — required agreement on the signed-in branches', () => {
    const CAMPAIGN_BRANCHES = [
        ['campaign list', 'campaigns=1&entity=group&id=11', 'list_kpop_fandom_campaigns', () => Response.json([])],
        [
            'campaign report',
            'entity=group&id=11&scope=campaign&campaign=00000000-0000-4000-8000-000000000011',
            'get_kpop_fandom_report',
            () => Response.json({ status: 'ready', subject: { entity: 'group', id: '11', name: { en: 'Group' } } }),
        ],
    ] as const;
    const businessCalls = (upstream: ReturnType<typeof vi.fn>) =>
        upstream.mock.calls.filter(([input]) => String(input).includes('/rest/v1/rpc/'));

    it.each(CAMPAIGN_BRANCHES)('%s: not agreed gives 403 REQUIRED_AGREEMENT and never calls the campaign RPC', async (_label, query) => {
        signedIn('required');
        const upstream = vi.fn(async () => Response.json([]));
        vi.stubGlobal('fetch', upstream);
        const r = await request(query);
        expect(r.status).toBe(403);
        expect((await r.json()).code).toBe('REQUIRED_AGREEMENT');
        expect(r.headers.get('cache-control')).toContain('no-store');
        expect(businessCalls(upstream)).toEqual([]);
        expect(rpc).toHaveBeenCalledWith('get_required_agreement_status');
    });

    it.each(CAMPAIGN_BRANCHES)('%s: status unavailable gives 503 with Retry-After', async (_label, query) => {
        signedIn('unavailable');
        const upstream = vi.fn(async () => Response.json([]));
        vi.stubGlobal('fetch', upstream);
        const r = await request(query);
        expect(r.status).toBe(503);
        expect(r.headers.get('retry-after')).toBe('5');
        expect((await r.json()).code).toBe('REQUIRED_AGREEMENT_UNAVAILABLE');
        expect(businessCalls(upstream)).toEqual([]);
    });

    it.each(CAMPAIGN_BRANCHES)('%s: agreed gives the campaign RPC result with the caller token', async (_label, query, name, reply) => {
        signedIn('agreed');
        const upstream = vi.fn(async () => reply());
        vi.stubGlobal('fetch', upstream);
        const r = await request(query);
        expect(r.status).toBe(200);
        expect(businessCalls(upstream)).toHaveLength(1);
        const [input, init] = businessCalls(upstream)[0] as [URL, RequestInit];
        expect(String(input)).toContain('/rest/v1/rpc/' + name);
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer viewer');
    });

    it.each(CAMPAIGN_BRANCHES)('%s: a cookie session that Auth does not verify is signed out (403 forbidden)', async (_label, query) => {
        signedIn('agreed');
        getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthApiError', status: 403, code: 'bad_jwt' } });
        const upstream = vi.fn(async () => Response.json([]));
        vi.stubGlobal('fetch', upstream);
        const r = await request(query);
        expect(r.status).toBe(403);
        expect(await r.json()).toEqual({ error: 'forbidden' });
        expect(upstream).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalled();
    });

    it.each(CAMPAIGN_BRANCHES)('%s: no user and no error is signed out (403 forbidden)', async (_label, query) => {
        signedIn('agreed');
        getUser.mockResolvedValue({ data: { user: null }, error: null });
        const upstream = vi.fn(async () => Response.json([]));
        vi.stubGlobal('fetch', upstream);
        const r = await request(query);
        expect(r.status).toBe(403);
        expect(await r.json()).toEqual({ error: 'forbidden' });
        expect(upstream).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalled();
    });

    // Auth 장애는 로그아웃의 근거가 아니다. 동의한 회원에게 forbidden 을 보이지 않는다(V3).
    it.each(CAMPAIGN_BRANCHES)('%s: Auth unreachable gives the unavailable answer and makes no RPC call', async (_label, query) => {
        signedIn('agreed');
        getUser.mockResolvedValue({
            data: { user: null },
            error: Object.assign(new Error('fetch failed'), { name: 'AuthRetryableFetchError', status: 503 }),
        });
        const upstream = vi.fn(async () => Response.json([]));
        vi.stubGlobal('fetch', upstream);
        const r = await request(query);
        expect(r.status).toBe(503);
        expect(await r.json()).toEqual({ error: 'unavailable' });
        expect(r.headers.get('cache-control')).toBe('private, no-store');
        expect(r.headers.get('vary')).toBe('Cookie, Authorization');
        expect(upstream).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalled();
    });

    // 다른 요청과 겹친 검증(409 conflict)·코드 없는 4xx 는 로그아웃의 근거가 아니다.
    it.each(
        CAMPAIGN_BRANCHES.flatMap(([label, query]) => [
            [label, '409 conflict', query, { name: 'AuthApiError', status: 409, code: 'conflict' }],
            [label, '코드 없는 401', query, { name: 'AuthApiError', status: 401 }],
        ]),
    )('%s: Auth error %s gives the unavailable answer and makes no RPC call', async (_label, _kind, query, error) => {
        signedIn('agreed');
        getUser.mockResolvedValue({ data: { user: null }, error });
        const upstream = vi.fn(async () => Response.json([]));
        vi.stubGlobal('fetch', upstream);
        const r = await request(query);
        expect(r.status).toBe(503);
        expect(await r.json()).toEqual({ error: 'unavailable' });
        expect(upstream).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalled();
    });

    it.each([
        ['search', 'q=Rin', () => Response.json([])],
        ['public report', 'id=65&entity=group&country=ID', () => Response.json({ status: 'ready' })],
    ])('the %s branch stays open and makes no status call', async (_label, query, reply) => {
        signedIn('required');
        const upstream = vi.fn(async () => reply());
        vi.stubGlobal('fetch', upstream);
        const r = await request(query);
        expect(r.status).toBe(200);
        expect(rpc).not.toHaveBeenCalled();
        expect(getUser).not.toHaveBeenCalled();
        expect(new Headers((upstream.mock.calls[0] as unknown as [URL, RequestInit])[1].headers).get('authorization')).toBe('Bearer public');
    });
});
