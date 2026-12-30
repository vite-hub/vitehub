import { describe, expect, it } from "vitest"

import { vivariServiceWorkerSource } from "../src/vivari-sw.ts"

const stateUrl = "https://app.test/assets/state.json"

function startWorker(saved: unknown) {
  const files = new Map<string, string>([[stateUrl, JSON.stringify(saved)]])
  const listeners: ((event: unknown) => void)[] = []
  const cache = {
    match: async (url: string) => files.has(url) ? { json: async () => JSON.parse(files.get(url)!), text: async () => files.get(url)! } : undefined,
    put: async (url: string, response: Response) => { files.set(url, await response.text()) },
  }
  const scope = {
    location: new URL("https://app.test/"),
    caches: { open: async () => cache },
    FetchEvent: class { respondWith() {} },
    self: { addEventListener: (_type: string, listener: (event: unknown) => void) => listeners.push(listener) },
    importScripts() {},
    handlePreview: () => null,
    routeByClient: () => null,
    fetch: async () => null,
  }
  const source = vivariServiceWorkerSource({ assets: "/assets/", base: "/", networkPaths: [], vivari: "/vivari.js" })
  new Function(...Object.keys(scope), source)(...Object.values(scope))
  const waits: Promise<unknown>[] = []
  return {
    async navigate(clientId: string, port: number) {
      listeners[0]!({
        request: { url: `https://app.test/preview/${port}/`, mode: "navigate", destination: "iframe" },
        resultingClientId: clientId,
        waitUntil: (work: Promise<unknown>) => waits.push(work),
        stopImmediatePropagation() {},
        respondWith() {},
      })
      await Promise.all(waits)
    },
    savedClients: () => (JSON.parse(files.get(stateUrl)!) as { frames: [string, number][] }).frames.map(([id]) => id),
  }
}

describe("vivariServiceWorkerSource", () => {
  it("keeps the frames opened after a restart when the saved list is full", async () => {
    const saved = { frames: Array.from({ length: 64 }, (_, index) => [`old-${index}`, 3000]), port: 3000 }
    const worker = startWorker(saved)
    await worker.navigate("first", 3001)
    await worker.navigate("second", 3002)
    await new Promise(resolve => setTimeout(resolve, 10))
    await worker.navigate("third", 3003)
    const kept = worker.savedClients()
    expect(kept).toHaveLength(64)
    expect(kept).toEqual(expect.arrayContaining(["first", "second", "third"]))
    expect(kept).not.toContain("old-0")
  })
})
