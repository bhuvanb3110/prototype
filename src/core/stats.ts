import type { StageSummary, StatsSnapshot } from './types.js';

/** Nearest-rank percentile. With small n, p95 is close to the max — the UI shows n next to it. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

export function summarize(values: number[]): StageSummary {
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, p50: percentile(s, 50), p95: percentile(s, 95), max: s.length ? s[s.length - 1] : null };
}

export class Stats {
  private samples = new Map<string, number[]>();
  private counters = new Map<string, number>();

  record(stage: string, ms: number): void {
    const arr = this.samples.get(stage) ?? [];
    arr.push(ms);
    this.samples.set(stage, arr);
  }

  inc(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  snapshot(): StatsSnapshot {
    const stages: StatsSnapshot['stages'] = {};
    for (const [k, v] of this.samples) stages[k] = summarize(v);
    return { stages, counters: Object.fromEntries(this.counters) };
  }
}
