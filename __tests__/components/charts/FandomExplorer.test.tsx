import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import FandomExplorer from '@/components/charts/FandomExplorer';
import { sampleFandom } from '@/lib/charts/fandom-preview';
import { fandomParams } from '@/lib/charts/fandom';
import en from '@/public/locales/en.json';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
    useSearchParams: () => search,
    usePathname: () => '/en/charts/artists',
    useRouter: () => ({ push: vi.fn() }),
}));
const redirectMock = vi.fn();
vi.mock('@/lib/required-agreement/handle-required-agreement', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/required-agreement/handle-required-agreement')>()),
    redirectToRequiredAgreement: (...args: unknown[]) => redirectMock(...args),
}));
afterEach(() => {
    vi.unstubAllGlobals();
    redirectMock.mockReset();
});

it.each([true, false])('rejects a search result from the other data source (preview=%s)', async (preview) => {
    const subject = { entity: 'group', id: '11', name: { en: 'Unmatched source' }, group_name: null };
    const headers = new Headers();
    if (!preview) headers.set('X-Picnic-Data', 'synthetic');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([subject], { headers })));
    render(<FandomExplorer locale="en" chart={en.kpop_dashboard} copy={en.kpop_fandom} preview={preview} />);
    fireEvent.change(screen.getByPlaceholderText(en.kpop_fandom.searchHint), { target: { value: 'source' } });
    await screen.findByText(en.kpop_dashboard.error + ' · ' + en.kpop_dashboard.retry);
    expect(screen.queryByText('Unmatched source')).toBeNull();
});

const campaignId = '00000000-0000-4000-8000-000000000011';
const locales = import.meta.glob<typeof en>('../../../public/locales/*.json', { eager: true, import: 'default' });
const cases = Object.entries(locales).flatMap(([file, copy]) => {
    const locale = file.replace(/^.*\/|\.json$/g, '');
    return [{ locale, copy, company: false }, { locale, copy, company: true }];
});
it('covers the 12 languages', () => expect(cases).toHaveLength(24));
it.each(cases)('names the combined country and shows votes only to a company ($locale, company=$company)', async ({ locale, copy, company }) => {
    const cell = (value: number) => ({ status: 'available', value });
    const report = {
        status: 'ready', subject: { entity: 'artist', id: '11', name: { en: 'Unmatched source' }, group_name: null }, as_of: '2026-11-25T02:00:00Z',
        metrics: { voters: cell(120), votes: cell(340), purchaser_voters: cell(20), viewers: cell(80) }, metric_basis: {},
        series: [{ date: '2026-11-24', voters: cell(120), votes: cell(34560) }],
        markets: [{ country: 'OTHER', voters: cell(50), buyers: cell(10), paid_units: cell(1), net_amounts: [] }],
        ad_markets: [{ country: 'OTHER', viewers: cell(80) }], repeat_intervals: [], net_amounts: [],
        campaigns: [], series_basis: company ? 'completed_week' : 'published_window', country_basis: 'profile_at_publication',
    };
    search = new URLSearchParams(company
        ? { id: '11', entity: 'artist', country: 'ALL', days: '30', mode: 'direct', scope: 'campaign', campaign: campaignId }
        : { id: '11', entity: 'artist', country: 'OTHER', days: '30', mode: 'direct' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(String(url).includes('campaigns=1') ? [{ id: campaignId, name: 'Campaign', shared: false }] : report)));
    render(<FandomExplorer locale={locale} chart={copy.kpop_dashboard} copy={copy.kpop_fandom} preview={false} />);
    await screen.findByRole('heading', { name: /Unmatched source/ });
    const other = copy.kpop_dashboard.otherCountries;
    expect(other).toBeTruthy();
    expect(screen.getByRole('option', { name: other })).toHaveValue('OTHER');
    // The filter option and the voting market row.
    expect(screen.getAllByText(other)).toHaveLength(2);
    const votes = screen.queryAllByText(copy.kpop_dashboard.votes);
    if (company) {
        // Metric card and table column, with the daily amount.
        expect(votes).toHaveLength(2);
        expect(screen.getByText(new Intl.NumberFormat(locale).format(34560))).toBeInTheDocument();
    } else expect(votes).toHaveLength(0);
    search = new URLSearchParams();
});

it('hydrates without a mismatch when the browser names a country differently from the server', async () => {
    search = new URLSearchParams({ id: '11', entity: 'artist', country: 'ALL', days: '30', mode: 'direct' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    const page = <FandomExplorer locale="en" chart={en.kpop_dashboard} copy={en.kpop_fandom} preview={false} />;
    const names = vi.spyOn(Intl.DisplayNames.prototype, 'of').mockImplementation((code) => `server ${code}`);
    const root = document.createElement('div');
    root.innerHTML = renderToString(page);
    names.mockRestore();
    expect(root.innerHTML).toContain('server HK');
    document.body.append(root);
    const mismatch = vi.fn();
    const client = await act(async () => hydrateRoot(root, page, { onRecoverableError: mismatch }));
    expect(mismatch).not.toHaveBeenCalled();
    await act(async () => client.unmount());
    root.remove();
    search = new URLSearchParams();
});

const bases = Object.entries(locales).flatMap(([file, copy]) => {
    const locale = file.replace(/^.*\/|\.json$/g, '');
    return ['published_window', 'utc_daily', 'completed_week'].map((basis) => ({ locale, copy, basis }));
});
it.each(bases)('keeps the activity history out of the public report only ($locale, $basis)', async ({ locale, copy, basis }) => {
    const company = basis === 'completed_week';
    const cell = { status: 'available', value: 30 };
    const report = {
        status: 'ready', subject: { entity: 'artist', id: '11', name: { en: 'Report subject' }, group_name: null }, as_of: '2026-11-30T07:47:12Z',
        metrics: { voters: cell }, metric_basis: {}, series: [], series_basis: basis,
        markets: [{ country: 'KR', voters: cell, buyers: { status: 'unavailable', value: null }, paid_units: { status: 'unavailable', value: null } }],
        ad_markets: [], repeat_intervals: [], net_amounts: [], campaigns: [], country_basis: 'profile_at_publication',
    };
    search = new URLSearchParams({ id: '11', entity: 'artist', country: 'ALL', days: '30', mode: 'direct', ...(company ? { scope: 'campaign', campaign: campaignId } : {}) });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(String(url).includes('campaigns=1') ? [{ id: campaignId, name: 'Campaign', shared: false }] : report)));
    render(<FandomExplorer locale={locale} chart={copy.kpop_dashboard} copy={copy.kpop_fandom} preview={false} />);
    await screen.findByRole('heading', { name: /Report subject/ });
    expect(screen.queryAllByRole('heading', { name: copy.kpop_fandom.history })).toHaveLength(basis === 'published_window' ? 0 : 1);
    expect(screen.getByRole('heading', { name: copy.kpop_fandom.marketValue })).toBeInTheDocument();
    // The country option and the market row.
    expect(screen.getAllByText(new Intl.DisplayNames([locale], { type: 'region' }).of('KR')!)).toHaveLength(2);
    search = new URLSearchParams();
});

it('shows the investor preview without the activity history, like the public page', async () => {
    search = new URLSearchParams({ id: '65', entity: 'group', country: 'ALL', days: '30', mode: 'member_rollup' });
    const report = sampleFandom(fandomParams(search)!);
    expect(report).toMatchObject({ status: 'ready' });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(report, { headers: { 'X-Picnic-Data': 'synthetic' } })));
    render(<FandomExplorer locale="en" chart={en.kpop_dashboard} copy={en.kpop_fandom} preview={true} />);
    await screen.findByRole('heading', { name: en.kpop_fandom.marketValue });
    expect(screen.queryByRole('heading', { name: en.kpop_fandom.history })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Ad viewing markets' })).toBeNull();
    search = new URLSearchParams();
});

// PICNIC-3353: 캠페인 목록이 동의 전 회원에게 403 REQUIRED_AGREEMENT 로 답한다.
// chart.picnic.fan 은 페이지 게이트를 거치지 않으므로 이 화면이 직접 동의 화면으로 보내야 한다.
const campaignList = { id: '11', entity: 'artist', country: 'ALL', days: '30', mode: 'direct', scope: 'campaign' };
const renderCampaignList = (answer: () => Response) => {
    search = new URLSearchParams(campaignList);
    const fetchMock = vi.fn(async () => answer());
    vi.stubGlobal('fetch', fetchMock);
    render(<FandomExplorer locale="en" chart={en.kpop_dashboard} copy={en.kpop_fandom} preview={false} />);
    return fetchMock;
};

it('sends a member who has not agreed to the agreement screen once, without the forbidden text', async () => {
    // 이동을 시작한 경우(주 호스트). 화면은 지금처럼 바꾸지 않는다.
    redirectMock.mockReturnValue(true);
    const fetchMock = renderCampaignList(() =>
        Response.json({ success: false, error: 'agree first', code: 'REQUIRED_AGREEMENT' }, { status: 403 }),
    );
    await vi.waitFor(() => expect(redirectMock).toHaveBeenCalledTimes(1));
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(en.kpop_fandom.forbidden, { exact: false })).toBeNull();
    expect(screen.queryByText(en.kpop_dashboard.error, { exact: false })).toBeNull();
    expect(screen.queryByText(en.kpop_fandom.agreementRequired, { exact: false })).toBeNull();
    expect(screen.queryByRole('link', { name: en.kpop_fandom.agreementAction })).toBeNull();
    search = new URLSearchParams();
});

// 차트 호스트에서는 이동하지 않는다(동의 화면은 주 호스트에 있고 세션 쿠키는 호스트 전용이다).
it('shows the agreement notice in place when the agreement screen cannot be opened here', async () => {
    redirectMock.mockReturnValue(false);
    let agreed = false;
    const fetchMock = renderCampaignList(() =>
        agreed
            ? Response.json([{ id: campaignId, name: 'Campaign', shared: false }])
            : Response.json({ success: false, error: 'agree first', code: 'REQUIRED_AGREEMENT' }, { status: 403 }),
    );
    await screen.findByText(en.kpop_fandom.agreementRequired, { exact: false });
    const link = screen.getByRole('link', { name: en.kpop_fandom.agreementAction });
    expect(link).toHaveAttribute('href', '/en/required-agreement');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByText(en.kpop_fandom.forbidden, { exact: false })).toBeNull();
    expect(screen.queryByRole('link', { name: en.kpop_dashboard.b2bAction })).toBeNull();
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 같은 계정이 주 사이트나 앱에서 동의한 뒤 다시 시도하면 요청을 다시 보낸다.
    agreed = true;
    fireEvent.click(screen.getByRole('button', { name: en.kpop_dashboard.retry }));
    await screen.findByRole('option', { name: 'Campaign' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(en.kpop_fandom.agreementRequired, { exact: false })).toBeNull();
    search = new URLSearchParams();
});

// 세션은 호스트마다 따로라 주 사이트가 다른 계정일 수 있다. 안내는 이 화면에 로그인한 계정이 동의해야 한다고 밝힌다.
it.each(Object.keys(locales))('the agreement notice names where to agree, on the Picnic site or app (%s)', (file) => {
    expect(locales[file].kpop_fandom.agreementRequired).toContain('Picnic');
});
it('the agreement notice says the account signed in here must agree (en, ko)', () => {
    expect(en.kpop_fandom.agreementRequired).toContain('with the account that is signed in here');
    expect(locales['../../../public/locales/ko.json'].kpop_fandom.agreementRequired).toContain('이 화면에 로그인한 계정으로');
});

it('keeps the forbidden text for a caller without campaign access', async () => {
    renderCampaignList(() => Response.json({ error: 'forbidden' }, { status: 403 }));
    await screen.findByText(en.kpop_fandom.forbidden, { exact: false });
    expect(screen.getByRole('link', { name: en.kpop_dashboard.b2bAction })).toBeInTheDocument();
    expect(redirectMock).not.toHaveBeenCalled();
    search = new URLSearchParams();
});

it('shows the usual retry state when the agreement status cannot be read', async () => {
    renderCampaignList(() =>
        Response.json({ success: false, error: 'unavailable', code: 'REQUIRED_AGREEMENT_UNAVAILABLE' }, { status: 503 }),
    );
    await screen.findByRole('button', { name: en.kpop_dashboard.error + ' · ' + en.kpop_dashboard.retry });
    expect(screen.queryByText(en.kpop_fandom.forbidden, { exact: false })).toBeNull();
    expect(redirectMock).not.toHaveBeenCalled();
    search = new URLSearchParams();
});
