export interface Stats {
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  avg: number;
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(
    Math.ceil((p / 100) * sorted.length) - 1,
    sorted.length - 1,
  );
  return sorted[Math.max(0, idx)] ?? 0;
}

export function computeStats(samples: number[]): Stats {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = samples.reduce((a, b) => a + b, 0);
  return {
    min: sorted[0] ?? 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] ?? 0,
    avg: samples.length > 0 ? sum / samples.length : 0,
  };
}
