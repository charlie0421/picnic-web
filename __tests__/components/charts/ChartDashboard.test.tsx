import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ChartDashboard from '@/components/charts/ChartDashboard';
import en from '@/public/locales/en.json';
import { publicationTime } from '@/lib/charts/nearby';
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

const filtersOf = (url: string) => Object.fromEntries(new URL(url, 'https://example.test').searchParams);
/** A publication for the view that the address asks for. */
function answer(url: string, over: Record<string, unknown> = {}) {
  const base = fixture(), { days, ...filters } = filtersOf(url), length = Number(days);
  return {
    ...base, filters, available_countries: ['ALL', 'ID', 'KR'],
    period: { ...base.period, days: length, start: new Date(Date.parse(base.period.end) - length * 86400000).toISOString().slice(0, 10) },
    rankings: base.rankings.map(row => ({ ...row, entity: filters.entity, gender: filters.entity === 'group' && filters.group_gender !== 'all' ? filters.group_gender : null })),
    ...over,
  };
}
const rows = () => screen.getAllByRole('rowheader').map(cell => cell.textContent);
const label = (url: string) => { const f = filtersOf(url); return [f.country, f.days, f.entity, f.group_mode, f.group_gender, f.metric].join(' '); };

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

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
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => Response.json(answer(url, { status: 'suppressed' }))));
    render(<ChartDashboard locale="en" copy={copy} />);
    expect(await screen.findByText(copy.noDataTitle)).toBeInTheDocument();
    expect(screen.queryByText('Test Artist')).toBeNull();
    expect(screen.queryByRole('table', { name: new RegExp(copy.ranking) })).toBeNull();
    expect(screen.getByText(copy.sampleBadge, { selector: 'span' })).toBeInTheDocument();
  });
  it('opens the Indonesian artists and orders published rows by growth', async () => {
    const row = fixture().rankings[0];
    const fetcher = vi.fn().mockImplementation(async (url: string) => Response.json(answer(url, { rankings: [
      { ...row, name: { en: 'Artist One' }, growth_pct: { status: 'available', value: 5 } },
      { ...row, id: '2', name: { en: 'Artist Two' }, rank: 2, growth_pct: { status: 'available', value: 40 } },
    ] })));
    vi.stubGlobal('fetch', fetcher);
    render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Artist One');
    fireEvent.click(screen.getByRole('button', { name: copy.indonesiaMarket }));
    await waitFor(() => expect(rows()[0]).toContain('Artist Two'));
    expect(filtersOf(fetcher.mock.calls.at(-1)![0])).toEqual({ country: 'ID', days: '30', entity: 'artist', group_mode: 'direct', group_gender: 'all', metric: 'voters' });
    expect(screen.getByLabelText(copy.country)).toHaveValue('ID');
    expect(screen.queryByLabelText(copy.gender)).toBeNull();
    fireEvent.change(screen.getByLabelText(copy.orderBy), { target: { value: 'metric' } });
    expect(rows()[0]).toContain('Artist One');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('does not claim an order by growth when no growth is public', async () => {
    const row = fixture().rankings[0], hidden = { status: 'suppressed', value: null };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => Response.json(answer(url, { rankings: [
      { ...row, name: { en: 'Artist One' }, growth_pct: hidden }, { ...row, id: '2', name: { en: 'Artist Two' }, rank: 2, growth_pct: hidden },
    ] }))));
    render(<ChartDashboard locale="en" copy={copy} />);
    await screen.findByText('Artist One');
    fireEvent.click(screen.getByRole('button', { name: copy.indonesiaMarket }));
    await waitFor(() => expect(screen.getByLabelText(copy.country)).toHaveValue('ID'));
    await screen.findByText('Artist One');
    expect(screen.getByLabelText(copy.orderBy)).toHaveValue('metric');
    expect(screen.getByRole('option', { name: copy.growthOrder })).toBeDisabled();
    expect(rows()[0]).toContain('Artist One');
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

  it.each(['my', 'bn', 'th', 'en'])('writes the sample percentages with the same digits on the server and in every browser: %s', locale => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})));
    const { container } = render(<ChartDashboard locale={locale} copy={copy} />);
    const shown = Array.from(container.querySelectorAll('figure strong')).map(node => node.textContent!.replace(/[^\d%]/g, ''));
    expect(shown).toEqual(['47%', '38%', '15%', '65%', '30%', '5%']);
  });

  describe('when a view has no numbers', () => {
    /** Serves the listed views, hides every other one. */
    const serve = (open: string[], closed: Record<string, unknown> = { status: 'suppressed' }) => {
      const fetcher = vi.fn().mockImplementation(async (url: string) => Response.json(open.includes(label(url)) ? answer(url) : answer(url, closed)));
      vi.stubGlobal('fetch', fetcher);
      return fetcher;
    };
    const choose = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
    const shortcuts = () => within(screen.getByRole('region', { name: copy.nearby })).queryAllByRole('button').map(button => button.textContent);

    it('says why once, and offers the two closest views that have numbers', async () => {
      const fetcher = serve(['ALL 7 artist direct all voters', 'ALL 7 group member_rollup all voters', 'ALL 90 group member_rollup female voters', 'ALL 30 artist direct all voters', 'ALL 7 group member_rollup male voters']);
      render(<ChartDashboard locale="en" copy={copy} />);
      await screen.findByText('Test Artist');
      choose(copy.entity, 'group');
      await screen.findByText('Test Artist');
      fetcher.mockClear();
      choose(copy.gender, 'female');
      expect(await screen.findByText(copy.noDataTitle)).toBeInTheDocument();
      expect(screen.getByText(copy.noDataReason)).toBeInTheDocument();
      await waitFor(() => expect(shortcuts()).toHaveLength(2));
      expect(shortcuts()).toEqual([
        `${copy.allCountries} · ${copy.days.replace('{days}', '7')} · ${copy.group} · ${copy.memberRollup}`,
        `${copy.allCountries} · ${copy.days.replace('{days}', '90')} · ${copy.group} · ${copy.memberRollup} · ${copy.female}`,
      ]);
      expect(screen.queryByText(copy.suppressed)).toBeNull();
      expect(screen.queryByText(copy.unavailable)).toBeNull();
      expect(screen.queryByRole('heading', { name: copy.ranking })).toBeNull();
      expect(screen.queryByRole('heading', { name: copy.trend })).toBeNull();
      expect(screen.queryByText(copy.nearbyLoading)).toBeNull();
      // The chosen view and the candidates up to the second one with numbers. Nothing after it is asked.
      expect(fetcher.mock.calls.map(call => label(call[0]))).toEqual(['ALL 7 group member_rollup female voters', 'ALL 7 group member_rollup all voters', 'ALL 90 group member_rollup female voters']);
    });
    it('opens the view of a shortcut and keeps the keyboard focus on the results', async () => {
      serve(['ALL 30 artist direct all voters']);
      render(<ChartDashboard locale="en" copy={copy} />);
      const shortcut = await screen.findByRole('button', { name: `${copy.allCountries} · ${copy.days.replace('{days}', '30')} · ${copy.artist}` });
      shortcut.focus();
      fireEvent.click(shortcut);
      expect(await screen.findByText('Test Artist')).toBeInTheDocument();
      expect(screen.getByLabelText(copy.period)).toHaveValue('30');
      expect(screen.queryByText(copy.noDataTitle)).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('region', { name: copy.results }));
    });
    it('names the metric of a shortcut only when it changes', async () => {
      serve(['ALL 7 artist direct all voters', 'ALL 30 artist direct all voters']);
      render(<ChartDashboard locale="en" copy={copy} />);
      await screen.findByText('Test Artist');
      fireEvent.change(screen.getByLabelText(copy.metric, { selector: 'select' }), { target: { value: 'purchaser_voters' } });
      await waitFor(() => expect(shortcuts()).toHaveLength(2));
      expect(shortcuts()[0]).toBe(`${copy.allCountries} · ${copy.days.replace('{days}', '7')} · ${copy.artist} · ${copy.voters}`);
    });
    it('says when the next publication comes for a closed view', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-01T20:00:00Z') });
      serve(['ALL 30 artist direct all voters'], { status: 'empty', published_at: null, refresh_due_at: null });
      render(<ChartDashboard locale="en" copy={copy} />);
      expect(await screen.findByText(copy.noDataPending.replace('{time}', publicationTime('en', Date.now())))).toBeInTheDocument();
      expect(screen.queryByText(copy.noDataReason)).toBeNull();
      await waitFor(() => expect(shortcuts()).toHaveLength(1));
    });
    it('tells the two ways to add up a group apart', async () => {
      serve(['ALL 7 artist direct all voters', 'ALL 7 group direct male voters', 'ALL 7 group member_rollup male voters']);
      render(<ChartDashboard locale="en" copy={copy} />);
      await screen.findByText('Test Artist');
      choose(copy.entity, 'group');
      await screen.findByText(copy.noDataTitle);
      choose(copy.gender, 'male');
      fireEvent.click(screen.getByRole('radio', { name: copy.direct }));
      fireEvent.change(screen.getByLabelText(copy.metric, { selector: 'select' }), { target: { value: 'purchaser_voters' } });
      await waitFor(() => expect(shortcuts()).toHaveLength(2));
      const scope = `${copy.allCountries} · ${copy.days.replace('{days}', '7')} · ${copy.group}`;
      expect(shortcuts()).toEqual([`${scope} · ${copy.direct} · ${copy.male} · ${copy.voters}`, `${scope} · ${copy.memberRollup} · ${copy.male} · ${copy.voters}`]);
    });
    it('announces the search and what it found', async () => {
      serve(['ALL 30 artist direct all voters']);
      const { container } = render(<ChartDashboard locale="en" copy={copy} />);
      const live = container.querySelector('[aria-live="polite"]')!;
      await waitFor(() => expect(live).toHaveTextContent(copy.nearbyLoading));
      await waitFor(() => expect(live).toHaveTextContent(`${copy.nearby}: ${copy.allCountries} · ${copy.days.replace('{days}', '30')} · ${copy.artist}`));
      expect(live).not.toHaveTextContent(copy.nearbyLoading);
      expect(live).not.toHaveTextContent(copy.nearbyNone);
    });
    it('searches again for a view that it left, and shows no shortcut from before', async () => {
      const open = new Set(['ALL 30 artist direct all voters', 'KR 7 artist direct all voters']);
      let hold = false;
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
        if (hold && !label(url).includes(' 7 ')) return new Promise<Response>(() => {});
        return Response.json(open.has(label(url)) ? answer(url) : answer(url, { status: 'suppressed' }));
      }));
      render(<ChartDashboard locale="en" copy={copy} />);
      await waitFor(() => expect(shortcuts()).toHaveLength(1));
      choose(copy.country, 'KR');
      await screen.findByText('Test Artist');
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61000 });
      hold = true;
      choose(copy.country, 'ALL');
      await screen.findByText(copy.noDataTitle);
      expect(screen.queryByRole('region', { name: copy.nearby })).toBeNull();
    });
    it('lets no late answer change what it has seen since', async () => {
      // 90 days opens late for the search of 7 days. Meanwhile the visitor sees that 90 days has no numbers.
      let late: (value: Response) => void = () => {};
      let held = false;
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
        if (label(url) === 'ALL 90 artist direct all voters' && !held) { held = true; return new Promise<Response>(resolve => { late = resolve; }); }
        return Response.json(answer(url, { status: 'suppressed' }));
      }));
      render(<ChartDashboard locale="en" copy={copy} />);
      await screen.findByText(copy.nearbyLoading);
      await waitFor(() => expect(held).toBe(true));
      choose(copy.period, '90');
      await screen.findByText(copy.nearbyNone);
      late(Response.json(answer('/api/kpop-chart?country=ALL&days=90&entity=artist&group_mode=direct&group_gender=all&metric=voters')));
      await new Promise(resolve => setTimeout(resolve, 0));
      choose(copy.period, '7');
      await screen.findByText(copy.nearbyNone);
      expect(screen.queryByRole('region', { name: copy.nearby })).toBeNull();
    });
    it('does not offer a view that it has just seen without numbers', async () => {
      const open = new Set(['KR 90 artist direct all voters', 'KR 30 artist direct all voters']);
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => Response.json(open.has(label(url)) ? answer(url, { available_countries: ['ALL', 'KR'] }) : answer(url, { status: 'suppressed', available_countries: ['ALL', 'KR'] }))));
      render(<ChartDashboard locale="en" copy={copy} />);
      await screen.findByText(copy.noDataTitle);
      choose(copy.country, 'KR');
      await waitFor(() => expect(shortcuts()).toHaveLength(2));
      open.delete('KR 90 artist direct all voters');
      fireEvent.click(within(screen.getByRole('region', { name: copy.nearby })).getAllByRole('button')[0]);
      await waitFor(() => expect(screen.getByLabelText(copy.period)).toHaveValue('90'));
      await screen.findByText(copy.noDataTitle);
      choose(copy.period, '7');
      await waitFor(() => expect(shortcuts()).toEqual([expect.stringContaining(copy.days.replace('{days}', '30'))]));
    });
    it('treats a publication without a single number like a hidden one', async () => {
      const hidden = { status: 'suppressed', value: null };
      serve(['ALL 30 artist direct all voters'], { rankings: [], summary: { voters: hidden, votes: hidden, purchaser_voters: hidden, growth_pct: hidden } });
      render(<ChartDashboard locale="en" copy={copy} />);
      expect(await screen.findByText(copy.noDataReason)).toBeInTheDocument();
      await waitFor(() => expect(shortcuts()).toHaveLength(1));
    });
    it('keeps the page as it is when there are numbers without a ranking', async () => {
      const fetcher = vi.fn().mockImplementation(async (url: string) => Response.json(answer(url, { rankings: [] })));
      vi.stubGlobal('fetch', fetcher);
      render(<ChartDashboard locale="en" copy={copy} />);
      expect((await screen.findAllByText('100')).length).toBeGreaterThan(0);
      expect(screen.queryByText(copy.noDataTitle)).toBeNull();
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
    it('offers nothing when no close view has numbers, and says so', async () => {
      const fetcher = serve([]);
      render(<ChartDashboard locale="en" copy={copy} />);
      await screen.findByText(copy.noDataTitle);
      await waitFor(() => expect(screen.queryByText(copy.nearbyLoading)).toBeNull());
      expect(screen.queryByRole('region', { name: copy.nearby })).toBeNull();
      expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent(copy.nearbyNone);
      expect(fetcher.mock.calls.length).toBeLessThanOrEqual(9);
    });
    it('passes over a close view that fails to load', async () => {
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => label(url).startsWith('ALL 90') ? new Response('', { status: 503 }) : Response.json(label(url) === 'ALL 30 artist direct all voters' ? answer(url) : answer(url, { status: 'suppressed' }))));
      render(<ChartDashboard locale="en" copy={copy} />);
      await waitFor(() => expect(shortcuts()).toEqual([`${copy.allCountries} · ${copy.days.replace('{days}', '30')} · ${copy.artist}`]));
    });
    it('offers no expired publication', async () => {
      const old = new Date(Date.now() - 49 * 3600000).toISOString();
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => Response.json(label(url).startsWith('ALL 7') ? answer(url, { status: 'suppressed' })
        : answer(url, { published_at: old, refresh_due_at: old, period: { ...answer(url).period, end: old.slice(0, 10), start: new Date(Date.parse(old.slice(0, 10)) - Number(filtersOf(url).days) * 86400000).toISOString().slice(0, 10) } }))));
      render(<ChartDashboard locale="en" copy={copy} />);
      await screen.findByText(copy.noDataTitle);
      await waitFor(() => expect(screen.queryByText(copy.nearbyLoading)).toBeNull());
      expect(screen.queryByRole('region', { name: copy.nearby })).toBeNull();
    });
    it('drops the search of a view that is no longer chosen', async () => {
      const signals: AbortSignal[] = [];
      let late: (value: Response) => void = () => {};
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string, init: RequestInit) => {
        if (label(url) === 'ALL 7 artist direct all voters') return Response.json(answer(url, { status: 'suppressed' }));
        if (label(url) === 'KR 7 artist direct all voters') return Response.json(answer(url));
        signals.push(init.signal!);
        return new Promise<Response>(resolve => { late = resolve; });
      }));
      render(<ChartDashboard locale="en" copy={copy} />);
      await screen.findByText(copy.nearbyLoading);
      choose(copy.country, 'KR');
      await screen.findByText('Test Artist');
      expect(signals[0].aborted).toBe(true);
      late(Response.json(answer('/api/kpop-chart?country=ALL&days=90&entity=artist&group_mode=direct&group_gender=all&metric=voters')));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(screen.queryByRole('region', { name: copy.nearby })).toBeNull();
    });
    it('does not offer the shortcuts of the view before, while it looks for new ones', async () => {
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
        if (label(url).startsWith('KR') && label(url) !== 'KR 7 artist direct all voters') return new Promise<Response>(() => {});
        return Response.json(label(url) === 'ALL 30 artist direct all voters' ? answer(url) : answer(url, { status: 'suppressed' }));
      }));
      render(<ChartDashboard locale="en" copy={copy} />);
      await waitFor(() => expect(shortcuts()).toHaveLength(1));
      choose(copy.country, 'KR');
      await screen.findByText(copy.nearbyLoading);
      expect(screen.queryByRole('region', { name: copy.nearby })).toBeNull();
    });
    it('does not ask about the same view twice within a minute', async () => {
      const fetcher = serve(['ALL 30 artist direct all voters']);
      render(<ChartDashboard locale="en" copy={copy} />);
      await waitFor(() => expect(shortcuts()).toHaveLength(1));
      const asked = (view: string) => fetcher.mock.calls.filter(call => label(call[0]) === view).length;
      expect(asked('ALL 30 artist direct all voters')).toBe(1);
      choose(copy.country, 'KR');
      await waitFor(() => expect(shortcuts()).toHaveLength(1));
      expect(asked('ALL 30 artist direct all voters')).toBe(1);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61000 });
      choose(copy.country, 'ID');
      await waitFor(() => expect(asked('ALL 30 artist direct all voters')).toBe(2));
    });
  });
});
