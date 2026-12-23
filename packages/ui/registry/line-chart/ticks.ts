export function lineChartTicks(peak: number, count = 4): number[] {
  if (!(peak > 0) || !Number.isFinite(peak)) return [0];
  const rough = peak / count;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const normalized = rough / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  return Array.from({ length: Math.ceil(peak / step - 1e-9) + 1 }, (_, index) => Number((index * step).toFixed(digits)));
}
