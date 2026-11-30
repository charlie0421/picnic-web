import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import FandomExplorer from '@/components/charts/FandomExplorer';
import en from '@/public/locales/en.json';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
    useSearchParams: () => search,
    usePathname: () => '/en/charts/artists',
    useRouter: () => ({ push: vi.fn() }),
}));
afterEach(() => vi.unstubAllGlobals());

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

it('names the combined country in a fandom report and leaves out public vote volume', async () => {
    const cell = (value: number) => ({ status: 'available', value });
    const report = {
        status: 'ready', subject: { entity: 'artist', id: '11', name: { en: 'Unmatched source' }, group_name: null }, as_of: '2026-11-25T02:00:00Z',
        metrics: { voters: cell(120), votes: cell(340), purchaser_voters: cell(20) }, metric_basis: {},
        series: [{ date: '2026-11-24', voters: cell(120), votes: cell(340) }],
        markets: [{ country: 'OTHER', voters: cell(50), buyers: cell(10), paid_units: cell(1), net_amounts: [] }],
        ad_markets: [], repeat_intervals: [], net_amounts: [], campaigns: [], series_basis: 'published_window', country_basis: 'profile_at_publication',
    };
    search = new URLSearchParams({ id: '11', entity: 'artist', country: 'OTHER', days: '30', mode: 'direct' });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(report)));
    render(<FandomExplorer locale="en" chart={en.kpop_dashboard} copy={en.kpop_fandom} preview={false} />);
    await screen.findByRole('heading', { name: /Unmatched source/ });
    expect(screen.getByRole('option', { name: en.kpop_dashboard.otherCountries })).toHaveValue('OTHER');
    expect(screen.getAllByText(en.kpop_dashboard.otherCountries).length).toBeGreaterThan(1);
    expect(screen.queryByText(en.kpop_dashboard.votes)).toBeNull();
    search = new URLSearchParams();
});
