import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { expect, it } from "vitest"

import { freePort } from "./content-preview-fixture.ts"

const example = resolve(import.meta.dirname, "../../flags/examples/nuxt")
const execFileAsync = promisify(execFile)

it("passes the Flags example e2e on the dev server", async () => {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const server = spawn(join(example, "node_modules/.bin/nuxt"), ["dev", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: example,
    detached: true,
    env: { ...process.env, NO_COLOR: "1", NUXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let logs = ""
  server.stdout.on("data", (chunk: Buffer) => { logs += chunk.toString() })
  server.stderr.on("data", (chunk: Buffer) => { logs += chunk.toString() })
  try {
    const deadline = Date.now() + 240_000
    for (let ready = 0; ready < 3; await new Promise(done => setTimeout(done, 1000))) {
      if (server.exitCode !== null || Date.now() > deadline) throw new Error("The dev server of the Flags example did not start.")
      const response = await fetch(origin, { signal: AbortSignal.timeout(30_000) }).catch(() => undefined)
      ready = response?.status === 200 && (await response.text()).includes(`id="new-editor"`) ? ready + 1 : 0
    }
    const { stdout } = await execFileAsync(process.execPath, ["e2e.mjs"], { cwd: example, env: { ...process.env, FLAGS_E2E_URL: origin }, timeout: 120_000 })
    expect(stdout).toContain("flags e2e: ok")
  }
  catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n--- dev server output ---\n${logs.slice(-8000)}`, { cause: error })
  }
  finally {
    const exit = once(server, "exit")
    process.kill(-server.pid!, "SIGTERM")
    await Promise.race([exit, new Promise(done => setTimeout(done, 10_000))])
    if (server.exitCode === null && server.signalCode === null) process.kill(-server.pid!, "SIGKILL")
  }
}, 360_000)
