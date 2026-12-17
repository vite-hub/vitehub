import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { bootWebContainer } from "../src/index.ts"
import type { WebContainerRuntime, WebContainerRuntimeContainer } from "../src/index.ts"

function fakeRuntime() {
  let ready: (port: number, url: string) => void = () => {}
  let exit: (code: number) => void = () => {}
  const container = {
    fs: { readFile: async () => { throw new Error("ENOENT") } },
    mount: vi.fn(async () => {}),
    mountSnapshot: vi.fn(async () => {}),
    setPreviewScript: vi.fn(async () => {}),
    spawn: vi.fn(async () => ({
      output: new ReadableStream<string>({ start(controller) { controller.close() } }),
      input: new WritableStream<string>(),
      exit: new Promise<number>((resolve) => { exit = resolve }),
      kill: vi.fn(),
    })),
    export: vi.fn(async () => new Uint8Array()),
    onServerReady: (listener: (port: number, url: string) => void) => { ready = listener; return () => {} },
    onError: () => () => {},
    teardown: vi.fn(),
  } as unknown as WebContainerRuntimeContainer
  const runtime: WebContainerRuntime = { boot: async () => container }
  return { runtime, ready: (port: number, url: string) => ready(port, url), exit: (code: number) => exit(code) }
}

beforeEach(() => {
  vi.stubGlobal("document", {})
  vi.stubGlobal("crossOriginIsolated", true)
})
afterEach(() => { vi.unstubAllGlobals() })

describe("run with preview", () => {
  it("keeps starting when a different command listens on another port", async () => {
    const { runtime, ready, exit } = fakeRuntime()
    const app = await bootWebContainer({ runtime })
    await app.run(["node", "worker.js"], { env: { PORT: "4000" } })
    const run = await app.run(["node", "server.js"], { preview: true })
    ready(4000, "https://worker.example")
    expect(app.status.stage).toBe("starting")
    expect(app.preview.url).toBeUndefined()
    exit(1)
    await expect(run.previewReady).rejects.toThrow("The server exited with code 1 before it was ready.")
    expect(app.status.stage).toBe("error")
  })

  it("previews any command: starting, then ready", async () => {
    const { runtime, ready } = fakeRuntime()
    const stages: string[] = []
    const app = await bootWebContainer({ runtime, port: 4000, onStatus: status => stages.push(status.stage) })
    const run = await app.run(["node", "server/index.mjs"], { preview: true })
    expect(app.status.stage).toBe("starting")
    ready(4000, "https://preview.example")
    await expect(run.previewReady).resolves.toEqual({ port: 4000, url: "https://preview.example" })
    expect(app.status.stage).toBe("ready")
    expect(stages.slice(-2)).toEqual(["starting", "ready"])
  })

  it("rejects previewReady when the process exits before a server listens", async () => {
    const { runtime, exit } = fakeRuntime()
    const app = await bootWebContainer({ runtime })
    const run = await app.run(["node", "server/index.mjs"], { preview: true })
    exit(1)
    await expect(run.previewReady).rejects.toThrow("The server exited with code 1 before it was ready.")
    expect(app.status).toMatchObject({ stage: "error", error: { message: "The server exited with code 1 before it was ready." } })
  })

  it("leaves previewReady undefined without the option, and allows one preview run at a time", async () => {
    const { runtime } = fakeRuntime()
    const app = await bootWebContainer({ runtime })
    expect((await app.run(["node", "seed.js"])).previewReady).toBeUndefined()
    await app.run(["node", "server.js"], { preview: true })
    await expect(app.run(["node", "other.js"], { preview: true })).rejects.toMatchObject({ code: "WEB_CONTAINER_DEV_RUNNING" })
  })
})
