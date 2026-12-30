import { onTestFinished, vi } from "vitest"

export function stubWorkerRuntime() {
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
  onTestFinished(() => { vi.unstubAllGlobals() })
}
