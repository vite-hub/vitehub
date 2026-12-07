import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname } from "node:path"

import { capabilities } from "../../src/drivers/vercel.ts"
import { LocalMachine } from "./machine.ts"
import { defineSandboxConformance } from "./spec.ts"

import type { VercelSandboxCommand, VercelSandboxCreateOptions, VercelSandboxInstance } from "../../src/drivers/vercel.ts"
import type { MachineEvent } from "./machine.ts"

const port = 38417
let machine: LocalMachine | undefined
let created: VercelSandboxCreateOptions | undefined
let extended: number[] = []
let policies: unknown[] = []

function local(): LocalMachine {
  if (!machine) throw new Error("The Vercel conformance machine is not set up.")
  return machine
}

async function write(path: string, contents: Uint8Array): Promise<void> {
  const target = local().path(path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, contents)
}

function command(cmd: string, args: readonly string[], options: { cwd?: string, env?: Record<string, string>, stdin?: boolean }): VercelSandboxCommand {
  const process = local().start(cmd, args, options)
  const writer = process.stdin?.getWriter()
  const output = (type: "stderr" | "stdout") => process.events.map(event => event.type === type ? event.data : "").join("")
  return {
    async closeStdin() {
      await writer?.close()
    },
    async kill() {
      process.child.kill()
    },
    async *logs() {
      const pending: MachineEvent[] = []
      let wake: (() => void) | undefined
      process.follow((event) => {
        pending.push(event)
        wake?.()
      })
      while (true) {
        const event = pending.shift()
        if (!event) {
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          continue
        }
        if (event.type === "exit") return
        yield { data: event.data, stream: event.type }
      }
    },
    async stderr() {
      await process.exit
      return output("stderr")
    },
    async stdout() {
      await process.exit
      return output("stdout")
    },
    async wait() {
      return { exitCode: await process.exit }
    },
    async writeStdin(data) {
      await writer?.write(data)
    },
  }
}

function instance(): VercelSandboxInstance {
  return {
    domain: exposed => `http://127.0.0.1:${exposed}`,
    async extendTimeout(milliseconds) {
      extended.push(milliseconds)
    },
    async updateNetworkPolicy(policy) {
      policies.push(policy)
    },
    fs: {
      async exists(path) {
        return await stat(local().path(path)).then(() => true, () => false)
      },
      async lstat(path) {
        return await lstat(local().path(path))
      },
      async mkdir(path, options = {}) {
        return await mkdir(local().path(path), { recursive: options.recursive === true })
      },
      async readFile(path) {
        return await readFile(local().path(path))
      },
      async readdir(path) {
        return await readdir(local().path(path))
      },
      async rename(source, destination) {
        await rename(local().path(source), local().path(destination))
      },
      async rm(path, options = {}) {
        await rm(local().path(path), { force: options.force === true, recursive: options.recursive === true })
      },
      async stat(path) {
        return await stat(local().path(path))
      },
      async writeFile(path, contents) {
        await write(path, contents)
      },
    },
    async mkDir(path) {
      await mkdir(local().path(path), { recursive: true })
    },
    async readFileToBuffer({ path }) {
      return await readFile(local().path(path)).catch(() => null)
    },
    async runCommand(options) {
      return command(options.cmd, options.args ?? [], options)
    },
    async stop() {
      await local().reset()
    },
    async writeFiles(files) {
      for (const file of files) await write(file.path, file.content)
    },
  }
}

defineSandboxConformance({
  name: "vercel",
  column: "Vercel",
  capabilities,
  port,
  async setup() {
    extended = []
    policies = []
    machine = await LocalMachine.create(["/workspace", "/home"])
  },
  driver() {
    return {
      kind: "vercel",
      create: async (options) => {
        created = options
        return instance()
      },
      ports: [port],
    }
  },
  extended: () => extended,
  networkPolicies: () => policies,
  async credentialRequest(host, headers) {
    const policy = created?.networkPolicy
    const allow = typeof policy === "object" ? policy.allow : undefined
    const rules = allow && !Array.isArray(allow) ? Reflect.get(allow, host) ?? [] : []
    for (const rule of rules) {
      const { match, transform } = rule as { match: { headers: { key: { exact: string }, value: { exact: string } }[] }, transform: { headers: Record<string, string> }[] }
      if (match.headers.every(({ key, value }) => headers[key.exact] === value.exact))
        return Object.assign({ ...headers }, ...transform.map(item => item.headers))
    }
    return headers
  },
  async teardown() {
    await machine?.dispose()
    machine = undefined
  },
})
