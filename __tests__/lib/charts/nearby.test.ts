import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_FILTERS, parseChartFilters, type ChartFilters, type ChartSnapshot } from '@/lib/charts/contract';
import { hasChartNumbers, nearbyCharts, publicationTime } from '@/lib/charts/nearby';

const view = (over: Partial<ChartFilters>): ChartFilters => ({ ...DEFAULT_CHART_FILTERS, ...over });
const label = (f: ChartFilters) => [f.country, f.days, f.entity, f.group_mode, f.group_gender, f.metric].join(' ');

describe('views close to one without numbers', () => {
  it('widens a girl-group view step by step', () => {
    expect(nearbyCharts(view({ country: 'ID', days: 30, entity: 'group', group_mode: 'member_rollup', group_gender: 'female' })).map(label)).toEqual([
      'ID 30 group member_rollup all voters',
      'ID 90 group member_rollup female voters',
      'ID 30 artist direct all voters',
      'ID 90 artist direct all voters',
      'ALL 30 group member_rollup all voters',
      'ALL 30 artist direct all voters',
    ]);
  });
  it('returns to voters first, and to the member total', () => {
    expect(nearbyCharts(view({ country: 'KR', entity: 'group', group_gender: 'male', metric: 'purchaser_voters' })).map(label).slice(0, 3)).toEqual([
      'KR 7 group direct male voters',
      'KR 7 group member_rollup male voters',
      'KR 7 group member_rollup all voters',
    ]);
  });
  it('widens the period and the country of an artist view', () => {
    expect(nearbyCharts(view({ country: 'GB', days: 7 })).map(label)).toEqual([
      'GB 90 artist direct all voters',
      'GB 30 artist direct all voters',
      'ALL 7 artist direct all voters',
      'ALL 30 artist direct all voters',
    ]);
  });
  it('proposes only views that the API accepts, never the same one, and none twice', () => {
    for (const country of ['ALL', 'OTHER', 'UNKNOWN', 'ID']) for (const days of [7, 30, 90] as const) for (const metric of ['voters', 'purchaser_voters', 'votes'] as const)
      for (const shape of [view({}), ...(['direct', 'member_rollup'] as const).flatMap(group_mode => (['all', 'male', 'female', 'mixed'] as const).map(group_gender => view({ entity: 'group', group_mode, group_gender })))]) {
        const from = { ...shape, country, days, metric };
        const found = nearbyCharts(from);
        expect(found.map(label)).not.toContain(label(from));
        expect(new Set(found.map(label)).size).toBe(found.length);
        expect(found.length).toBeLessThanOrEqual(8);
        for (const next of found) {
          expect(parseChartFilters(new URLSearchParams(Object.entries(next).map(([k, v]) => [k, String(v)])))).toEqual(next);
          if (next.entity === 'artist') expect([next.group_mode, next.group_gender]).toEqual(['direct', 'all']);
        }
      }
  });
});

describe('whether a publication has numbers', () => {
  const hidden = { status: 'suppressed' as const, value: null };
  const base = { status: 'ready', rankings: [], series: [], summary: { voters: hidden, votes: hidden, purchaser_voters: hidden, growth_pct: hidden } } as unknown as ChartSnapshot;
  const known = { status: 'available' as const, value: 0 };
  it.each([
    ['hidden numbers only', base, false],
    ['only vote volume, which the page does not offer', { ...base, summary: { ...base.summary, votes: known } }, false],
    ['a hidden series', { ...base, series: [{ date: '2026-11-30', days: 1, value: hidden }] }, false],
    ['a ranking', { ...base, rankings: [{}] }, true],
    ['voters', { ...base, summary: { ...base.summary, voters: known } }, true],
    ['purchasers', { ...base, summary: { ...base.summary, purchaser_voters: known } }, true],
    ['growth', { ...base, summary: { ...base.summary, growth_pct: known } }, true],
    ['a visible point', { ...base, series: [{ date: '2026-11-30', days: 1, value: known }] }, true],
    ['a suppressed publication', { ...base, status: 'suppressed', rankings: [{}] }, false],
    ['a closed publication', { ...base, status: 'empty', rankings: [{}] }, false],
  ])('%s', (_, snapshot, expected) => { expect(hasChartNumbers(snapshot as ChartSnapshot)).toBe(expected); });
});

describe('the time of the next publication on the clock of the visitor', () => {
  it.each([
    ['in winter', '2026-12-01T20:00:00Z', 'America/New_York', '7:10 PM EST'],
    ['in summer', '2026-07-01T20:00:00Z', 'America/New_York', '8:10 PM EDT'],
    ['before it, hours before the clocks change', '2026-11-01T00:09:00Z', 'America/New_York', '8:10 PM EDT'],
    ['after it, hours before the clocks change', '2026-11-01T00:11:00Z', 'America/New_York', '7:10 PM EST'],
    ['at the moment of it', '2026-11-01T00:10:00Z', 'America/New_York', '7:10 PM EST'],
    ['in Seoul', '2026-12-01T20:00:00Z', 'Asia/Seoul', '9:10 AM GMT+9'],
    ['with a half-hour offset', '2026-12-01T20:00:00Z', 'Asia/Kolkata', '5:40 AM GMT+5:30'],
  ])('%s', (_, now, zone, expected) => { expect(publicationTime('en', Date.parse(now), zone).replace(/\s/g, ' ')).toBe(expected); });
});
