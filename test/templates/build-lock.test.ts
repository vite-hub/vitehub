import { spawn } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { signalProcessGroup } from "../consumer/packed-app.ts"
import { hasLiveGroupMember } from "../local/process.mjs"
import { nuxtBuild } from "./nuxt-build.ts"

const dirs: string[] = []
const groupFiles: string[] = []

afterEach(() => {
  for (const file of groupFiles.splice(0)) {
    try {
      const group = Number(readFileSync(file, "utf8"))
      if (group > 0) signalProcessGroup(group, "SIGKILL")
    }
    catch {}
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true })
})

function appDir() {
  const dir = mkdtempSync(join(tmpdir(), "vitehub-template-build-"))
  dirs.push(dir)
  mkdirSync(join(dir, ".nuxt"))
  mkdirSync(join(dir, "node_modules/.cache/nuxt/.nuxt"), { recursive: true })
  return dir
}

function script(dir: string, body: string) {
  const file = join(dir, "fake-nuxt.sh")
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

function buildWithDescendant(dir: string, tail: string) {
  const file = join(dir, "build.group")
  groupFiles.push(file)
  const command = script(dir, `trap '' TERM\nsleep 600 &\necho $$ > '${file}'\necho building\n${tail}`)
  const group = () => {
    const pid = Number(readFileSync(file, "utf8"))
    expect(pid).toBeGreaterThan(0)
    return pid
  }
  return { command, group }
}

async function expectGroupStopped(group: number) {
  await vi.waitFor(async () => {
    const live = process.platform === "linux" ? await hasLiveGroupMember(group) : signalProcessGroup(group, 0)
    expect(live).toBe(false)
  }, { timeout: 5000 })
}

describe.skipIf(process.platform === "win32")("template nuxt build", () => {
  it.each([".nuxt/nuxt.lock", "node_modules/.cache/nuxt/.nuxt/nuxt.lock", "node_modules/.cache/nuxt/output-1a2b3c4d.lock"])("never signals a process named by %s", async (file) => {
    const dir = appDir()
    const other = spawn("sleep", ["600"], { cwd: dir, stdio: "ignore" })
    const lock = JSON.stringify({ command: "build", cwd: dir, pid: other.pid, startedAt: Date.now() })
    try {
      writeFileSync(join(dir, file), lock)
      await nuxtBuild(dir, "node-server", { command: script(dir, "exit 0") })
      expect(other.exitCode).toBeNull()
      expect(other.signalCode).toBeNull()
      expect(readFileSync(join(dir, file), "utf8")).toBe(lock)
    }
    finally {
      other.kill("SIGKILL")
    }
  })

  it("leaves malformed locks for Nuxt to handle", async () => {
    const dir = appDir()
    const lock = join(dir, ".nuxt/nuxt.lock")
    writeFileSync(lock, "")
    await nuxtBuild(dir, "node-server", { command: script(dir, "exit 0") })
    expect(readFileSync(lock, "utf8")).toBe("")
  })

  it.each(["SIGINT", "SIGTERM", "SIGKILL"] as const)("stops the whole build after the worker exits on %s", async (signal) => {
    const dir = appDir()
    const { command, group } = buildWithDescendant(dir, "wait")
    const moduleURL = new URL("./nuxt-build.ts", import.meta.url)
    const worker = spawn(process.execPath, ["--input-type=module", "--eval", `
      import { nuxtBuild } from ${JSON.stringify(moduleURL.href)}
      await nuxtBuild(process.argv[1], "node-server", { command: process.argv[2] })
    `, dir, command], { stdio: "inherit" })
    const exited = new Promise(resolve => worker.once("exit", (code, signal) => resolve({ code, signal })))
    try {
      const pid = await vi.waitFor(group, { timeout: 5000 })
      expect(worker.kill(signal)).toBe(true)
      expect(await exited).toEqual({ code: null, signal })
      await expectGroupStopped(pid)
    }
    finally {
      worker.kill("SIGKILL")
    }
  })

  it("stops the whole build and reports its output when it passes the time limit", async () => {
    const dir = appDir()
    const { command, group } = buildWithDescendant(dir, "wait")
    await expect(nuxtBuild(dir, "node-server", { command, timeoutMs: 1000 })).rejects.toThrow(/did not finish in 1 s.*\nbuilding/)
    await expectGroupStopped(group())
  })

  it("stops detached build-group members after the command exits successfully", async () => {
    const dir = appDir()
    const { command, group } = buildWithDescendant(dir, "exit 0")
    await nuxtBuild(dir, "node-server", { command, timeoutMs: 1000 })
    await expectGroupStopped(group())
  })

  it("reports the exit code and output of a failed build", async () => {
    const dir = appDir()
    await expect(nuxtBuild(dir, "node-server", { command: script(dir, "echo broken module >&2\nexit 3") })).rejects.toThrow(/exit code 3\.\nbroken module/)
  })
})
