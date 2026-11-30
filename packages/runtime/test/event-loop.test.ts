import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"

import { watchEventLoop } from "../src/event-loop.ts"

const source = new URL("../src/event-loop.ts", import.meta.url)
const childSetup = [
  `const { watchEventLoop } = await import(${JSON.stringify(source.href)})`,
  "import { writeSync } from 'node:fs'",
  "const log = message => writeSync(2, message + '\\n')",
]
const execFileAsync = promisify(execFile)

function runChild(lines: string[], flags: string[] = []) {
  return execFileAsync(process.execPath, [...flags, "--input-type=module", "-e", [...childSetup, ...lines].join("\n")], {
    encoding: "utf8",
    timeout: 10_000,
  })
}

async function blockMainThreadOfChildFor(ms: number): Promise<string> {
  const { stderr } = await runChild([
    "watchEventLoop({ afterMs: 300, log })",
    "await new Promise(resolve => setTimeout(resolve, 300))",
    `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms})`,
    "await new Promise(resolve => setTimeout(resolve, 600))",
  ])
  return stderr
}

describe("watchEventLoop", () => {
  it("reports from a thread while the main thread is blocked, and again when it runs", async () => {
    const stderr = await blockMainThreadOfChildFor(1_200)
    expect(stderr).toMatch(/\[vitehub\] The event loop has not run for \d+\.\d s, so the server answers no request and runs no timer\./)
    if (process.platform === "linux") expect(stderr).toContain("Main thread: S (sleeping in a synchronous call)")
    expect(stderr).toMatch(/\[vitehub\] The event loop was blocked for 1\.\d s\. Requests and timers waited until it ran again\./)
  })

  it("stays quiet while the event loop keeps running", async () => {
    expect(await blockMainThreadOfChildFor(100)).toBe("")
  })

  it("does not keep the process alive", async () => {
    await runChild(["watchEventLoop({ afterMs: 300 })"])
  })

  it("continues startup when Node denies worker threads", async () => {
    const { stdout, stderr } = await runChild([
      "watchEventLoop({ log }).stop()",
      "writeSync(1, 'started\\n')",
    ], ["--permission", `--allow-fs-read=${fileURLToPath(new URL("../../../", import.meta.url))}`])
    expect(stdout).toBe("started\n")
    expect(stderr).toMatch(/event loop watcher could not start: .*--allow-worker/)
  })

  it("stays quiet when the wall clock changes", async () => {
    const { stderr } = await runChild([
      "watchEventLoop({ afterMs: 500, log })",
      "const now = Date.now",
      "await new Promise(resolve => setTimeout(resolve, 250))",
      "Date.now = () => now() - 15_000",
      "await new Promise(resolve => setTimeout(resolve, 750))",
      "Date.now = () => now() + 15_000",
      "await new Promise(resolve => setTimeout(resolve, 250))",
    ])
    expect(stderr).toBe("")
  })

  it.each([0, 99, 1.5, Number.NaN, Infinity])("rejects invalid afterMs %s", (afterMs) => {
    expect(() => watchEventLoop({ afterMs })).toThrow(expect.objectContaining({
      code: "RUNTIME_EVENT_LOOP_WARNING_INVALID",
      why: expect.stringContaining(`afterMs: ${afterMs}`),
    }))
  })
})
