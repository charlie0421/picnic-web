import { NextRequest, NextResponse } from 'next/server';
import { fandomParams, parseSubjects, parseFandomReport } from '@/lib/charts/fandom';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { isChartPreviewEnabled, sampleFandom } from '@/lib/charts/fandom-preview';
import { requireAgreementForUser } from '@/lib/required-agreement/server';
import { isDefinitelySignedOut } from '@/lib/required-agreement/page-gate';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' };
export async function GET(request: NextRequest) {
    const params = fandomParams(request.nextUrl.searchParams);
    if (!params) return NextResponse.json({ error: 'invalid_filters' }, { status: 400, headers });
    if (isChartPreviewEnabled()) {
        return NextResponse.json(sampleFandom(params), {
            headers: { ...headers, 'X-Picnic-Data': 'synthetic' },
        });
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL,
        key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) return NextResponse.json({ error: 'unavailable' }, { status: 503, headers });
    try {
        let auth = key;
        if (
            params.type === 'campaigns' ||
            (params.type === 'report' && params.filters.scope === 'campaign')
        ) {
            const client = await createSupabaseServerClient();
            // 쿠키 세션은 위조할 수 있다. Auth 서버로 확인한 사용자만 회원으로 본다.
            const { data: verified, error: authError } = await client.auth.getUser();
            if (!verified?.user) {
                // Auth 장애는 로그아웃이 아니다. 동의한 회원에게 forbidden 대신 일시 장애로 답한다.
                if (!isDefinitelySignedOut(authError))
                    return NextResponse.json({ error: 'unavailable' }, { status: 503, headers });
                return NextResponse.json({ error: 'forbidden' }, { status: 403, headers });
            }
            // 비공개 캠페인 자료는 필수 동의 전에 내주지 않는다(PICNIC-3353, D6).
            const agreementDenied = await requireAgreementForUser(client, verified.user.id);
            if (agreementDenied) return agreementDenied;
            const { data } = await client.auth.getSession();
            if (!data.session) return NextResponse.json({ error: 'forbidden' }, { status: 403, headers });
            auth = data.session.access_token;
        }
        let rpc: string, body: object;
        if (params.type === 'search') {
            rpc = 'search_kpop_fandom';
            body = { p_query: params.query, p_limit: 30 };
        } else if (params.type === 'campaigns') {
            rpc = 'list_kpop_fandom_campaigns';
            body = { p_entity: params.entity, p_id: params.id };
        } else {
            const f = params.filters;
            rpc = 'get_kpop_fandom_report';
            body = {
                p_entity: f.entity,
                p_id: f.id,
                p_country: f.country,
                p_days: f.days,
                p_scope: f.scope,
                p_group_mode: f.mode,
                p_campaign: f.campaign,
            };
        }
        const response = await fetch(new URL('/rest/v1/rpc/' + rpc, url), {
            method: 'POST',
            cache: 'no-store',
            signal: AbortSignal.timeout(15000),
            headers: { apikey: key, Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!response.ok) {
            const status = [401, 403].includes(response.status) ? 403 : response.status === 400 ? 400 : 503;
            return NextResponse.json(
                { error: status === 403 ? 'forbidden' : 'unavailable' },
                { status, headers },
            );
        }
        const raw: unknown = await response.json();
        if (params.type === 'search') return NextResponse.json(parseSubjects(raw), { headers });
        if (params.type === 'campaigns' && !Array.isArray(raw)) throw new Error('Invalid campaign list');
        if (params.type === 'campaigns')
            return NextResponse.json(parseFandomReport({ status: 'ready', campaigns: raw }).campaigns, {
                headers,
            });
        const result = parseFandomReport(raw, params.filters.scope, params.filters.country),
            f = params.filters;
        if (result.subject && (result.subject.id !== String(f.id) || result.subject.entity !== f.entity))
            throw new Error('Mismatched target');
        return NextResponse.json(result, { headers });
    } catch {
        return NextResponse.json({ error: 'unavailable' }, { status: 503, headers });
    }
}
