export interface ConformanceProbe {
  stepRuns: Record<string, number>
  runStarts: Record<string, number>
  attempts: Record<string, number[]>
  aborted: string[]
}

const store = globalThis as { __conformanceProbe?: ConformanceProbe }
export const probe: ConformanceProbe = store.__conformanceProbe ??= { stepRuns: {}, runStarts: {}, attempts: {}, aborted: [] }

export function resetProbe(): void {
  probe.stepRuns = {}
  probe.runStarts = {}
  probe.attempts = {}
  probe.aborted = []
}

export function countStep(name: string, attempt?: number): void {
  probe.stepRuns[name] = (probe.stepRuns[name] ?? 0) + 1
  if (attempt !== undefined) (probe.attempts[name] ??= []).push(attempt)
}
