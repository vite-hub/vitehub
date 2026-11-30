import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

const source = fileURLToPath(new URL("../src/event-loop.ts", import.meta.url))

function blockMainThreadOfChildFor(ms: number): string {
  const script = [
    `const { watchEventLoop } = await import(${JSON.stringify(source)})`,
    "watchEventLoop({ afterMs: 300 })",
    "await new Promise(resolve => setTimeout(resolve, 300))",
    `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms})`,
    "await new Promise(resolve => setTimeout(resolve, 600))",
  ].join("\n")
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 })
  expect(child.status).toBe(0)
  return child.stderr
}

describe("watchEventLoop", () => {
  it("reports from a thread while the main thread is blocked, and again when it runs", () => {
    const stderr = blockMainThreadOfChildFor(1_200)
    expect(stderr).toMatch(/\[vitehub\] The event loop has not run for \d+\.\d s, so the server answers no request and runs no timer\./)
    if (process.platform === "linux") expect(stderr).toContain("Main thread: S (sleeping in a synchronous call)")
    expect(stderr).toMatch(/\[vitehub\] The event loop was blocked for 1\.\d s\. Requests and timers waited until it ran again\./)
  })

  it("stays quiet while the event loop keeps running", () => {
    expect(blockMainThreadOfChildFor(100)).toBe("")
  })

  it("does not keep the process alive", () => {
    const script = `const { watchEventLoop } = await import(${JSON.stringify(source)}); watchEventLoop({ afterMs: 300 })`
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 5_000 })
    expect(child.error).toBeUndefined()
    expect(child.status).toBe(0)
  })
})
