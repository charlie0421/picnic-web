import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ChartDashboard from '@/components/charts/ChartDashboard';
import en from '@/public/locales/en.json';
import type { ChartCopy } from '@/lib/charts/copy';

const copy = en.kpop_dashboard as ChartCopy;
const fixture = () => ({
  schema_version: 1, status: 'ready', published_at: new Date().toISOString(), refresh_due_at: new Date(Date.now() + 86400000).toISOString(),
  period: { start: new Date(Date.parse(new Date().toISOString().slice(0, 10)) - 7 * 86400000).toISOString().slice(0, 10), end: new Date().toISOString().slice(0, 10), days: 7 },
  filters: { country: 'ALL', entity: 'artist', group_mode: 'direct', group_gender: 'all', metric: 'voters' },
  available_countries: ['ALL', 'KR'], available_days: [7, 30, 90],
  summary: Object.fromEntries(['voters', 'votes', 'purchaser_voters', 'growth_pct'].map(key => [key, { status: 'available', value: 100 }])),
  rankings: [{ id: '1', name: { en: 'Test Artist' }, entity: 'artist', gender: null, rank: 1, value: { status: 'available', value: 100 }, growth_pct: { status: 'unavailable', value: null } }], series: [],
});

afterEach(() => vi.unstubAllGlobals());

describe('public chart experience', () => {
  it('clears the previous scope while loading another one and reports a failed fetch honestly', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(fixture())).mockResolvedValueOnce(new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Test Artist');
    fireEvent.change(screen.getByLabelText(copy.entity), { target: { value: 'group' } });
    expect(screen.queryByText('Test Artist')).toBeNull();
    await screen.findByRole('button', { name: copy.retry });
    expect(screen.getByRole('link', { name: copy.b2bAction })).toHaveAttribute('href', '/en/charts/business');
    expect(screen.getByRole('group', { name: copy.groupMode })).toBeInTheDocument();
  });
  it('does not show identifying rows from a suppressed response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...fixture(), status: 'suppressed' })));
    render(<ChartDashboard locale="en" copy={copy} />);
    await waitFor(() => expect(screen.queryByText(copy.loading)).toBeNull());
    const table = screen.getByRole('table', { name: `${copy.ranking} · ${copy.voters}` });
    expect(within(table).queryByText('Test Artist')).toBeNull();
    expect(within(table).getByText(copy.suppressed)).toBeInTheDocument();
    expect(screen.getByText(copy.sampleBadge, { selector: 'span' })).toBeInTheDocument();
  });
  it('opens the Indonesian girl-group market and orders published rows by growth', async () => {
    const base = fixture();
    const row = base.rankings[0];
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(base)).mockResolvedValueOnce(Response.json({
      ...base, available_countries: ['ALL','ID'], period: { ...base.period, days: 30, start: new Date(Date.parse(base.period.end) - 30 * 86400000).toISOString().slice(0,10) },
      filters: { ...base.filters, country: 'ID', entity: 'group', group_mode: 'member_rollup', group_gender: 'female' },
      rankings: [
        { ...row, entity: 'group', gender: 'female', name: { en: 'Group One' }, growth_pct: { status: 'available', value: 5 } },
        { ...row, id: '2', entity: 'group', gender: 'female', name: { en: 'Group Two' }, rank: 2, growth_pct: { status: 'available', value: 40 } },
      ]
    }));
    vi.stubGlobal('fetch', fetcher);
    render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Test Artist');
    fireEvent.click(screen.getByRole('button', { name: copy.indonesiaMarket }));
    await screen.findByText('Group Two');
    const rows = () => screen.getAllByRole('rowheader').map(cell => cell.textContent);
    expect(rows()[0]).toContain('Group Two');
    expect(screen.getByLabelText(copy.country)).toHaveValue('ID');
    expect(screen.getByLabelText(copy.gender)).toHaveValue('female');
    fireEvent.change(screen.getByLabelText(copy.orderBy), { target: { value: 'metric' } });
    expect(rows()[0]).toContain('Group One');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('identifies rankings that use existing profile countries', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...fixture(), country_basis: 'profile_at_publication' })));
    render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Test Artist');
    expect(screen.getByText(copy.profileCountryNote)).toBeInTheDocument();
    expect(screen.queryByText(copy.countryNote)).toBeNull();
  });
  it('marks the dashboard itself when a deployment serves synthetic votes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(fixture(), { headers: { 'X-Picnic-Data': 'synthetic' } })));
    render(<ChartDashboard locale="en" copy={copy} syntheticPreview />);
    await screen.findByText('Test Artist');
    expect(screen.getByRole('note', {name: copy.sampleBadge})).toHaveTextContent(copy.sampleBadge);
  });
  it('withholds a live response on a page labeled as a fictional preview', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(fixture())));
    render(<ChartDashboard locale="en" copy={copy} syntheticPreview />);
    await screen.findByRole('button', { name: copy.retry });
    expect(screen.queryByText('Test Artist')).toBeNull();
  });
  it('draws weekly points of the 90-day window as one line and labels each week', async () => {
    const end = Date.parse(new Date().toISOString().slice(0, 10));
    const iso = (days: number) => new Date(end - days * 86400000).toISOString().slice(0, 10);
    const base = fixture();
    const weekly = {
      ...base, series_granularity: 'week', filters: base.filters, period: { start: iso(90), end: iso(0), days: 90 },
      series: Array.from({ length: 13 }, (_, i) => ({ date: i === 0 ? iso(90) : iso(7 * (13 - i)), days: i === 0 ? 6 : 7, value: i === 6 ? { status: 'suppressed', value: null } : { status: 'available', value: 100 } })),
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(base)).mockResolvedValueOnce(Response.json(weekly)));
    const { container } = render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Test Artist');
    expect(screen.getByRole('heading', { name: copy.trend })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(copy.period), { target: { value: '90' } });
    await screen.findByRole('heading', { name: copy.trendWeekly });
    // 12 visible points: the hidden week breaks the line once, so 5 + 5 segments remain.
    expect(container.querySelectorAll('svg[role="img"] circle')).toHaveLength(12);
    expect(container.querySelectorAll('svg[role="img"] line[stroke-width="3"]')).toHaveLength(10);
    expect(screen.getByText(copy.weeklyNote)).toBeInTheDocument();
    expect(screen.queryByText(copy.dailyNote)).toBeNull();
    const table = screen.getByRole('region', { name: copy.trendTable, hidden: true });
    const day = (value: string) => new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value));
    const labels = within(table).getAllByRole('rowheader', { hidden: true }).map(cell => cell.textContent);
    expect(labels[0]).toBe(`${day(iso(90))} – ${day(iso(85))}`);
    expect(labels[1]).toBe(`${day(iso(84))} – ${day(iso(78))}`);
    expect(labels[12]).toBe(`${day(iso(7))} – ${day(iso(1))}`);
    const axis = Array.from(container.querySelectorAll('svg[role="img"] text')).map(node => node.textContent);
    expect(axis.slice(-2)).toEqual([iso(90), iso(1)]);
  });
  it('names the combined country and explains it when it is selected', async () => {
    const base = { ...fixture(), available_countries: ['ALL', 'KR', 'OTHER', 'UNKNOWN'] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(base)).mockResolvedValueOnce(Response.json({ ...base, filters: { ...base.filters, country: 'OTHER' } })));
    render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Test Artist');
    expect(screen.getByRole('option', { name: copy.otherCountries })).toHaveValue('OTHER');
    expect(screen.queryByText(copy.otherCountriesNote)).toBeNull();
    fireEvent.change(screen.getByLabelText(copy.country), { target: { value: 'OTHER' } });
    await screen.findByText('Test Artist');
    expect(screen.getByText(copy.otherCountriesNote)).toBeInTheDocument();
  });
  it('leaves out vote volume, which the first publication cannot release', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(fixture())));
    render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Test Artist');
    expect(within(screen.getByLabelText(copy.metric, { selector: 'select' })).queryByRole('option', { name: copy.votes })).toBeNull();
    expect(screen.queryByText(copy.votes)).toBeNull();
    expect(screen.getAllByText(copy.purchaser_voters).length).toBeGreaterThan(0);
  });
  it('opens groups with the member total, the aggregation that has public results', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(fixture()));
    vi.stubGlobal('fetch', fetcher);
    render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Test Artist');
    fireEvent.change(screen.getByLabelText(copy.entity), { target: { value: 'group' } });
    expect(screen.getByRole('radio', { name: copy.memberRollup })).toBeChecked();
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain('group_mode=member_rollup');
    fireEvent.change(screen.getByLabelText(copy.entity), { target: { value: 'artist' } });
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain('group_mode=direct');
  });
  it('always offers a same-origin localized inquiry route', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(fixture())));
    render(<ChartDashboard locale="ko" copy={copy} />);
    await screen.findByText('Test Artist');
    expect(screen.getByRole('link', { name: copy.b2bAction })).toHaveAttribute('href', '/ko/charts/business');
  });
});
