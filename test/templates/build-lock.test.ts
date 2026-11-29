import { spawn } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { nuxtBuild } from "./templates.ts"

const dirs: string[] = []
const pids: number[] = []

afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL")
    }
    catch {}
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true })
})

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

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

function leftoverBuild(dir: string, { cwd = dir, file = "node_modules/.cache/nuxt/.nuxt/nuxt.lock" } = {}) {
  const child = spawn("sleep", ["600"], { stdio: "ignore" })
  pids.push(child.pid!)
  writeFileSync(join(dir, file), JSON.stringify({ command: "build", cwd, pid: child.pid, startedAt: Date.now() }))
  return child.pid!
}

async function waitUntil(check: () => boolean) {
  for (let attempt = 0; attempt < 50 && !check(); attempt++) await new Promise(resolve => setTimeout(resolve, 100))
  return check()
}

describe("template nuxt build", () => {
  it.each([".nuxt/nuxt.lock", "node_modules/.cache/nuxt/.nuxt/nuxt.lock", "node_modules/.cache/nuxt/output-1a2b3c4d.lock"])("stops a build that an earlier run left in the same app (%s)", async (file) => {
    const dir = appDir()
    const leftover = leftoverBuild(dir, { file })
    await nuxtBuild(dir, "node-server", { command: script(dir, "exit 0") })
    expect(await waitUntil(() => !alive(leftover))).toBe(true)
  })


  it("leaves a build of another folder alone", async () => {
    const dir = appDir()
    const other = leftoverBuild(dir, { cwd: "/somewhere/else" })
    await nuxtBuild(dir, "node-server", { command: script(dir, "exit 0") })
    expect(alive(other)).toBe(true)
  })

  it("stops the whole build when it passes the time limit", async () => {
    const dir = appDir()
    const command = script(dir, `sleep 600 &\necho $! > "${join(dir, "grandchild.pid")}"\nwait`)
    await expect(nuxtBuild(dir, "node-server", { command, timeoutMs: 500 })).rejects.toThrow("did not finish in 0.5 s")
    const grandchild = Number(readFileSync(join(dir, "grandchild.pid"), "utf8"))
    expect(await waitUntil(() => !alive(grandchild))).toBe(true)
  })

  it("reports the exit code and output of a failed build", async () => {
    const dir = appDir()
    await expect(nuxtBuild(dir, "node-server", { command: script(dir, "echo broken module\nexit 3") })).rejects.toThrow(/exit code 3\.\nbroken module/)
  })
})
