import { spawn } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { sandboxShellCapabilities } from "../../src/capabilities.ts"
import { sandboxShell } from "../../src/index.ts"
import { defineShellConformance } from "./spec.ts"

import type { CommandRunner } from "@vite-hub/runtime/execution"

let root: string | undefined

const hostRunner: CommandRunner = {
  exec: (command, args = [], options = {}) => new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { cwd: options.cwd, detached: true, env: { ...process.env, ...options.env } })
    let stdout = ""
    let stderr = ""
    options.signal?.addEventListener("abort", () => {
      if (child.pid) process.kill(-child.pid, "SIGKILL")
      reject(options.signal?.reason)
    }, { once: true })
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString() })
    child.on("close", code => resolve([undefined, { exitCode: code ?? 137, stderr, stdout }]))
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error)
    })
    child.stdin.end(options.stdin)
  }),
}

defineShellConformance({
  name: "sandbox",
  column: "`sandbox`",
  capabilities: sandboxShellCapabilities,
  async setup(files) {
    root = await mkdtemp(join(tmpdir(), "vitehub-shell-conformance-"))
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), content)
    }
  },
  driver: () => sandboxShell(hostRunner),
  cwd() {
    if (!root) throw new Error("The Sandbox conformance root is not set up.")
    return root
  },
  async teardown() {
    if (root) await rm(root, { force: true, recursive: true })
    root = undefined
  },
})
