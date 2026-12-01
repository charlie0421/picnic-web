'use client';

import { useEffect, useRef, useState } from 'react';
import { chartFreshness, type ChartFilters } from '@/lib/charts/contract';
import { loadChart } from '@/lib/charts/load';
import { nearbyCharts } from '@/lib/charts/nearby';

const WANTED = 2;
const REMEMBER_MS = 60_000;
const LIMIT_MS = 15_000;

type Search = { key: string | null; done: boolean; found: ChartFilters[] };

/** Looks, one after the other, for close views with a ranking. Pass null when the page has numbers. */
export function useNearbyCharts(filters: ChartFilters | null, syntheticPreview: boolean): { searching: boolean; found: ChartFilters[] } {
  const key = filters && JSON.stringify(filters);
  const [search, setSearch] = useState<Search>({ key: null, done: false, found: [] });
  const known = useRef(new Map<string, { at: number; ranked: boolean }>());

  useEffect(() => {
    if (!key) return;
    const from = JSON.parse(key) as ChartFilters;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), LIMIT_MS);
    let active = true;
    const ranked = async (view: ChartFilters) => {
      const id = JSON.stringify(view), seen = known.current.get(id);
      if (seen && Date.now() - seen.at < REMEMBER_MS) return seen.ranked;
      try {
        const snapshot = await loadChart(view, syntheticPreview, controller.signal);
        const result = snapshot.status === 'ready' && snapshot.rankings.length > 0 && chartFreshness(snapshot, Date.now()) !== 'expired';
        known.current.set(id, { at: Date.now(), ranked: result });
        return result;
      } catch { return false; }
    };
    (async () => {
      const found: ChartFilters[] = [];
      for (const view of nearbyCharts(from)) {
        if (!active || controller.signal.aborted || found.length === WANTED) break;
        if (await ranked(view)) found.push(view);
      }
      clearTimeout(timeout);
      if (active) setSearch({ key, done: true, found });
    })();
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [key, syntheticPreview]);

  const current = key !== null && search.key === key;
  return { searching: key !== null && !current, found: current ? search.found : [] };
}
