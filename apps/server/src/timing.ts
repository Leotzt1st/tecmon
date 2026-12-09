/** Aggregate timing without retaining request, account or character identifiers. */
export class Timing {
  private readonly recent = new Float64Array(1024);
  private count = 0;

  record(ms: number) {
    this.recent[this.count++ % this.recent.length] = ms;
  }

  async measure<T>(run: () => Promise<T>) {
    const started = performance.now();
    try {
      return await run();
    } finally {
      this.record(performance.now() - started);
    }
  }

  snapshot() {
    const n = Math.min(this.count, this.recent.length);
    const ordered = this.recent.slice(0, n).sort();
    const percentile = (p: number) => ordered[Math.ceil(n * p) - 1] ?? null;
    return {
      count: this.count,
      n,
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
    };
  }
}
