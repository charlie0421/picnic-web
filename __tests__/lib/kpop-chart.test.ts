import { describe, expect, it } from 'vitest';
import { chartFreshness, chartHref, chartHostPath, isChartHost, parseChartSnapshot, parseChartFilters } from '@/lib/charts/contract';

const available = (value: number) => ({ status: 'available', value });
const filters = { country: 'ALL', days: 7, entity: 'artist', group_mode: 'direct', group_gender: 'all', metric: 'voters' } as const;
const fixture = () => ({
  schema_version: 1, status: 'ready', published_at: '2026-11-25T02:00:00Z', refresh_due_at: '2026-11-26T02:00:00Z',
  period: { start: '2026-11-18', end: '2026-11-25', days: 7 }, filters,
  available_countries: ['ALL', 'UNKNOWN', 'KR'], available_days: [7, 30, 90],
  summary: { voters: available(100), votes: available(500), purchaser_voters: available(20), growth_pct: available(-12.5) },
  rankings: [{ id: 'artist-1', name: { en: 'Artist' }, entity: 'artist', gender: null, rank: 1, value: available(100), growth_pct: available(-12.5) }],
  series: [{ date: '2026-11-18', value: available(10) }],
});

describe('public chart boundary', () => {
  it('marks late refreshes stale and expires a publication at exactly 48 hours', () => {
    const publication = { published_at: '2026-11-25T02:00:00Z', refresh_due_at: '2026-11-26T02:00:00Z' };
    expect(chartFreshness(publication, Date.parse('2026-11-26T02:00:01Z'))).toBe('stale');
    expect(chartFreshness(publication, Date.parse('2026-11-27T01:59:59Z'))).toBe('stale');
    expect(chartFreshness(publication, Date.parse('2026-11-27T02:00:00Z'))).toBe('expired');
  });
  it('keeps the country attribution of a release and rejects unsupported methods', () => {
    expect(parseChartSnapshot({ ...fixture(), country_basis: 'profile_at_publication' }, filters).country_basis).toBe('profile_at_publication');
    expect(parseChartSnapshot(fixture(), filters).country_basis).toBeNull();
    expect(parseChartSnapshot({ ...fixture(), country_basis: 'vote_time_verified' }, filters).country_basis).toBe('vote_time_verified');
    expect(() => parseChartSnapshot({ ...fixture(), country_basis: 'nationality' }, filters)).toThrow();
  });
  it('rejects unsupported filters instead of broadening the data request', () => {
    expect(parseChartFilters(new URLSearchParams('days=365'))).toBeNull();
    expect(parseChartFilters(new URLSearchParams('country=kr'))).toBeNull();
    expect(parseChartFilters(new URLSearchParams())).toEqual(filters);
  });
  it('keeps negative growth but hides unsafe quantities', () => {
    const input = fixture();
    input.summary.voters.value = Number.MAX_SAFE_INTEGER + 1;
    const parsed = parseChartSnapshot(input, filters);
    expect(parsed.summary.voters).toEqual({ status: 'unavailable', value: null });
    expect(parsed.summary.growth_pct.value).toBe(-12.5);
  });
  it('removes all identifying rows and numbers from a suppressed snapshot', () => {
    const input = { ...fixture(), status: 'suppressed' };
    const parsed = parseChartSnapshot(input, filters);
    expect(parsed.rankings).toEqual([]);
    expect(parsed.series).toEqual([]);
    expect(parsed.summary.voters).toEqual({ status: 'suppressed', value: null });
  });
  it('never exposes hidden cell values or extra raw fields', () => {
    const input = fixture();
    Object.assign(input.summary.voters, { status: 'suppressed', value: 4, user_ids: ['secret'] });
    expect(parseChartSnapshot(input, filters).summary.voters).toEqual({ status: 'suppressed', value: null });
  });
  it('rejects a ranking that identifies an entity whose metric was suppressed', () => {
    const input = fixture();
    Object.assign(input.rankings[0].value, { status: 'suppressed', value: null });
    expect(() => parseChartSnapshot(input, filters)).toThrow();
  });
  it('uses only the catalogue CDN for optional artist pictures', () => {
    const input = fixture();
    Object.assign(input.rankings[0], { image_url: 'https://cdn.picnic.fan.evil.test/artist.jpg' });
    expect(parseChartSnapshot(input, filters).rankings[0].image_url).toBeNull();
    Object.assign(input.rankings[0], { image_url: 'https://cdn.picnic.fan/artist.jpg' });
    expect(parseChartSnapshot(input, filters).rankings[0].image_url).toBe('https://cdn.picnic.fan/artist.jpg');
  });
  it('rejects filter mismatch and dates outside the published exclusive period', () => {
    expect(() => parseChartSnapshot({ ...fixture(), filters: { ...filters, country: 'KR' } }, filters)).toThrow();
    const input = fixture();
    input.series[0].date = '2026-11-25';
    expect(() => parseChartSnapshot(input, filters)).toThrow();
  });
  it('accepts the combined country of small markets as a filter and an option', () => {
    expect(parseChartFilters(new URLSearchParams('country=OTHER'))?.country).toBe('OTHER');
    expect(parseChartFilters(new URLSearchParams('country=OTHERS'))).toBeNull();
    const input = { ...fixture(), available_countries: ['ALL', 'KR', 'OTHER', 'UNKNOWN'] };
    expect(parseChartSnapshot(input, filters).available_countries).toContain('OTHER');
  });
  it('keeps daily points at one day and rejects a longer daily point', () => {
    const parsed = parseChartSnapshot(fixture(), filters);
    expect(parsed.series_granularity).toBe('day');
    expect(parsed.series[0]).toEqual({ date: '2026-11-18', days: 1, value: available(10) });
    expect(() => parseChartSnapshot({ ...fixture(), series: [{ date: '2026-11-18', days: 7, value: available(10) }] }, filters)).toThrow();
  });
  it('keeps the length of every weekly point of the 90-day window', () => {
    const weekly = { ...filters, days: 90 } as const;
    const end = Date.parse('2026-11-25');
    const iso = (days: number) => new Date(end - days * 86400000).toISOString().slice(0, 10);
    const series = Array.from({ length: 13 }, (_, i) => i === 0
      ? { date: iso(90), days: 6, value: available(100) }
      : { date: iso(7 * (13 - i)), days: 7, value: i === 5 ? { status: 'suppressed', value: 9 } : available(100 + i * 10) });
    const input = { ...fixture(), series_granularity: 'week', filters: weekly, period: { start: iso(90), end: '2026-11-25', days: 90 }, series };
    const parsed = parseChartSnapshot(input, weekly);
    expect(parsed.series_granularity).toBe('week');
    expect(parsed.series).toHaveLength(13);
    expect(parsed.series.map(point => point.days)).toEqual([6, ...Array(12).fill(7)]);
    expect(parsed.series[5].value).toEqual({ status: 'suppressed', value: null });
    const overlap = series.map((point, i) => i === 1 ? { ...point, date: iso(86) } : point);
    expect(() => parseChartSnapshot({ ...input, series: overlap }, weekly)).toThrow();
    const beyond = series.map((point, i) => i === 12 ? { ...point, date: iso(3) } : point);
    expect(() => parseChartSnapshot({ ...input, series: beyond }, weekly)).toThrow();
    expect(() => parseChartSnapshot({ ...input, series_granularity: 'month' }, weekly)).toThrow();
    expect(() => parseChartSnapshot({ ...input, series: [{ date: iso(90), days: 0, value: available(1) }] }, weekly)).toThrow();
    // Weekly metadata must be complete: a missing or wrong length would turn a week into a single date.
    const lengths = (days: unknown) => series.map(point => ({ ...point, days }));
    for (const days of [undefined, null, 1, 2, 6, 7, '7']) expect(() => parseChartSnapshot({ ...input, series: lengths(days) }, weekly)).toThrow();
    expect(() => parseChartSnapshot({ ...input, series: series.slice(1) }, weekly)).toThrow();
    expect(() => parseChartSnapshot({ ...input, series: series.slice(0, 12) }, weekly)).toThrow();
    expect(parseChartSnapshot({ ...input, series: [] }, weekly).series).toEqual([]);
    for (const days of [7, 30] as const) {
      const short = { ...filters, days };
      expect(() => parseChartSnapshot({ ...fixture(), series_granularity: 'week', filters: short, period: { start: iso(days), end: '2026-11-25', days }, series: [] }, short)).toThrow();
    }
  });
  it('still reads the daily 90-day series of an older publication, but not null lengths', () => {
    const daily = { ...filters, days: 90 } as const;
    const end = Date.parse('2026-11-25');
    const iso = (days: number) => new Date(end - days * 86400000).toISOString().slice(0, 10);
    const series = Array.from({ length: 90 }, (_, i) => ({ date: iso(90 - i), value: available(10) }));
    const input = { ...fixture(), filters: daily, period: { start: iso(90), end: '2026-11-25', days: 90 }, series };
    const parsed = parseChartSnapshot(input, daily);
    expect(parsed.series_granularity).toBe('day');
    expect(parsed.series).toHaveLength(90);
    expect(parsed.series.every(point => point.days === 1)).toBe(true);
    expect(() => parseChartSnapshot({ ...input, series: [{ ...series[0], days: null }] }, daily)).toThrow();
    expect(() => parseChartSnapshot({ ...input, series_granularity: null }, daily)).toThrow();
  });
  it('routes only the exact chart host, and links stay on the host the visitor is on', () => {
    expect(chartHostPath('chart.picnic.fan', '/ko', 'en')).toBe('/ko/charts');
    expect(chartHostPath('chart.picnic.fan', '/', 'ja')).toBe('/ja/charts');
    expect(chartHostPath('chart.picnic.fan.evil.test', '/', 'ko')).toBeNull();
    expect(chartHostPath('chart.picnic.fan', '/en/vote', 'en')).toBeNull();
    expect(chartHref('ko')).toBe('/ko/charts');
    expect(chartHref('zh-tw')).toBe('/zh-tw/charts');
    expect(chartHref('xx')).toBe('/en/charts');
  });
  it('names the chart host exactly, ignoring case', () => {
    expect(isChartHost('chart.picnic.fan')).toBe(true);
    expect(isChartHost('Chart.Picnic.Fan')).toBe(true);
    expect(isChartHost('chart.picnic.fan.evil.test')).toBe(false);
    expect(isChartHost('www.picnic.fan')).toBe(false);
    expect(isChartHost(null)).toBe(false);
    expect(isChartHost(undefined)).toBe(false);
    expect(isChartHost('')).toBe(false);
  });
});
