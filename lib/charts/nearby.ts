import { PUBLIC_CHART_METRICS, type ChartFilters, type ChartSnapshot } from './contract';

const same = (a: ChartFilters, b: ChartFilters) => JSON.stringify(a) === JSON.stringify(b);

/** Views close to one without numbers, closest first. They only widen it: none is promised to have numbers. */
export function nearbyCharts(filters: ChartFilters): ChartFilters[] {
  const group = filters.entity === 'group';
  const voters: ChartFilters = { ...filters, metric: 'voters' };
  const rollup: ChartFilters = group ? { ...voters, group_mode: 'member_rollup' } : voters;
  const artists = (country: string, days: ChartFilters['days']): ChartFilters => ({ country, days, entity: 'artist', group_mode: 'direct', group_gender: 'all', metric: 'voters' });
  return [
    voters,
    rollup,
    { ...rollup, group_gender: 'all' as const },
    { ...rollup, days: 90 as const },
    artists(filters.country, 30),
    artists(filters.country, 90),
    { ...rollup, country: 'ALL', group_gender: 'all' as const },
    artists('ALL', 30),
  ].filter((view, index, all) => !same(view, filters) && all.findIndex(other => same(other, view)) === index);
}

/** Whether the page has anything to show for this publication. */
export function hasChartNumbers(snapshot: ChartSnapshot): boolean {
  return snapshot.status === 'ready' && (snapshot.rankings.length > 0
    || [...PUBLIC_CHART_METRICS, 'growth_pct' as const].some(metric => snapshot.summary[metric].status === 'available')
    || snapshot.series.some(point => point.value.status === 'available'));
}

/** The next daily publication, 00:10 UTC, on the clock of the visitor. Daylight saving time decides which hour that is. */
export function publicationTime(locale: string, now: number, timeZone?: string): string {
  const day = 86400000, offset = 10 * 60000;
  const next = Math.floor((now - offset) / day) * day + day + offset;
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone }).format(next);
}
