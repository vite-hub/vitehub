import { onTestFinished, vi } from "vitest"

export function useFakeTimersForTest(): void {
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
}
