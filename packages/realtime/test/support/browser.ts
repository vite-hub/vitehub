import { onTestFinished, vi } from "vitest"

export interface StubLocation {
  host: string
  protocol: string
}

export function stubBrowser(location: StubLocation, socket: unknown): void {
  vi.stubGlobal("window", { location })
  vi.stubGlobal("WebSocket", socket)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
}

export function useFakeTimers(options?: Parameters<typeof vi.useFakeTimers>[0]): void {
  vi.useFakeTimers(options)
  onTestFinished(() => {
    vi.useRealTimers()
  })
}
