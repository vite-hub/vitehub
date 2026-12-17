import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { bootWebContainer } from "../src/index.ts"
import type { WebContainerRuntime, WebContainerRuntimeContainer } from "../src/index.ts"

beforeEach(() => {
  vi.stubGlobal("document", {})
  vi.stubGlobal("crossOriginIsolated", true)
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe("WebContainer runtime", () => {
  it("boots, mounts, spawns, exports and tears down through a custom runtime", async () => {
    let serverReady: (port: number, url: string) => void = () => {}
    const spawned = {
      output: new ReadableStream<string>({ start(controller) { controller.close() } }),
      input: new WritableStream<string>(),
      exit: Promise.resolve(0),
      kill: vi.fn(),
    }
    const container = {
      fs: { readFile: vi.fn(async () => { throw new Error("ENOENT") }) },
      mount: vi.fn(async () => {}),
      mountSnapshot: vi.fn(async () => {}),
      setPreviewScript: vi.fn(async () => {}),
      spawn: vi.fn(async () => spawned),
      export: vi.fn(async () => new Uint8Array([1])),
      onServerReady: vi.fn((listener: (port: number, url: string) => void) => { serverReady = listener; return () => {} }),
      onError: vi.fn(() => () => {}),
      teardown: vi.fn(),
    } as unknown as WebContainerRuntimeContainer
    const runtime: WebContainerRuntime = { boot: vi.fn(async () => container) }

    const app = await bootWebContainer({ runtime, coep: "require-corp", workdirName: "app", files: { "a.txt": "a" }, snapshot: new Uint8Array([9]), previewScript: "window.x = 1" })
    expect(runtime.boot).toHaveBeenCalledWith({ coep: "require-corp", workdirName: "app" })
    expect(container.setPreviewScript).toHaveBeenCalledWith("window.x = 1")
    expect(container.mountSnapshot).toHaveBeenCalledWith(new Uint8Array([9]))
    expect(container.mount).toHaveBeenCalledWith({ "a.txt": { file: { contents: "a" } } })

    const run = await app.run("dev")
    expect(container.spawn).toHaveBeenCalledWith("npm", ["run", "dev"], expect.objectContaining({ env: expect.objectContaining({ PORT: "3000" }) }))
    serverReady(3000, "https://preview.example")
    expect(await run.previewReady).toEqual({ port: 3000, url: "https://preview.example" })
    expect(await app.export({ excludes: ["node_modules"] })).toEqual(new Uint8Array([1]))
    expect(container.export).toHaveBeenCalledWith(".", { excludes: ["node_modules"] })
    app.teardown()
    expect(container.teardown).toHaveBeenCalled()
  })
})
