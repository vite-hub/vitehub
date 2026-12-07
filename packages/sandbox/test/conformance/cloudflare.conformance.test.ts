import { randomUUID } from "node:crypto"
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname } from "node:path"

import { capabilities } from "../../src/drivers/cloudflare.ts"
import { LocalMachine } from "./machine.ts"
import { defineSandboxConformance } from "./spec.ts"

import type { CloudflareSandboxDurableObject } from "../../src/internal/cloudflare-durable-object.ts"
import type { MachineProcess } from "./machine.ts"

let machine: LocalMachine | undefined

function local(): LocalMachine {
  if (!machine) throw new Error("The Cloudflare conformance machine is not set up.")
  return machine
}

async function exists(path: string): Promise<boolean> {
  return await access(path).then(() => true, () => false)
}

function durableObject(): CloudflareSandboxDurableObject {
  const processes = new Map<string, MachineProcess>()
  const encoder = new TextEncoder()
  return {
    async check() {},
    async configure() {},
    async cancelExec() {},
    async deleteFile(path) {
      await rm(local().path(path), { force: true })
      return { success: true }
    },
    async destroy() {
      for (const process of processes.values()) process.child.kill("SIGKILL")
      processes.clear()
      await local().reset()
    },
    async exec(command, options = {}) {
      const result = await local().run(command, { cwd: options.cwd, env: options.env, input: options.stdin })
      return { ...result, success: result.exitCode === 0 }
    },
    async exists(path) {
      return { exists: await exists(local().path(path)) }
    },
    async mkdir(path, options = {}) {
      await mkdir(local().path(path), { recursive: options.recursive === true })
      return { success: true }
    },
    async moveFile(source, destination) {
      await rename(local().path(source), local().path(destination))
      return { success: true }
    },
    async readFile(path) {
      const target = local().path(path)
      if (!(await exists(target))) return { content: "", success: false }
      return { content: (await readFile(target)).toString("base64"), success: true }
    },
    async startProcess(command, options = {}) {
      const process = local().start("sh", ["-c", command], options)
      const id = randomUUID()
      processes.set(id, process)
      return {
        id,
        ...(process.stdin ? { stdin: process.stdin } : {}),
        async getLogs() {
          const output = (type: "stderr" | "stdout") => process.events.map(event => event.type === type ? event.data : "").join("")
          return { stderr: output("stderr"), stdout: output("stdout") }
        },
        async kill() {
          process.child.kill()
        },
        async waitForExit() {
          return { exitCode: await process.exit }
        },
      }
    },
    async streamProcessLogs(processId) {
      const process = processes.get(processId)
      if (!process) throw new Error(`No process ${processId}`)
      return new ReadableStream<Uint8Array>({
        start(controller) {
          process.follow((event) => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
            if (event.type === "exit") controller.close()
          })
        },
      })
    },
    async writeFile(path, contents) {
      const target = local().path(path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, Buffer.from(contents, "base64"))
      return { success: true }
    },
  }
}

defineSandboxConformance({
  name: "cloudflare",
  column: "Cloudflare",
  capabilities,
  port: 38417,
  async setup() {
    machine = await LocalMachine.create(["/workspace", "/home"])
  },
  driver() {
    const target = durableObject()
    return { kind: "cloudflare", namespace: { get: () => target, idFromName: name => name } }
  },
  async teardown() {
    await machine?.dispose()
    machine = undefined
  },
})
