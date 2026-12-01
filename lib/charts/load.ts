import { parseChartSnapshot, type ChartFilters, type ChartSnapshot } from './contract';

/** Reads one published view. Real and fictional numbers never stand on the same page. */
export async function loadChart(filters: ChartFilters, syntheticPreview: boolean, signal: AbortSignal): Promise<ChartSnapshot> {
  const params = new URLSearchParams(Object.entries(filters).map(([name, value]) => [name, String(value)]));
  const response = await fetch(`/api/kpop-chart?${params}`, { signal, credentials: 'omit', cache: 'no-store' });
  if (!response.ok || syntheticPreview !== (response.headers.get('X-Picnic-Data') === 'synthetic')) throw new Error('Snapshot unavailable');
  return parseChartSnapshot(await response.json(), filters);
}
