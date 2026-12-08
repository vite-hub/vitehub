import { randomUUID } from "node:crypto"
import { cp, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import type { VercelSandboxCommand, VercelSandboxInstance } from "../../src/drivers/vercel.ts"
import type { LocalMachine, MachineEvent } from "./machine.ts"

async function write(local: () => LocalMachine, path: string, contents: Uint8Array): Promise<void> {
  const target = local().path(path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, contents)
}

function command(local: () => LocalMachine, cmd: string, args: readonly string[], options: { cwd?: string, env?: Record<string, string>, stdin?: boolean }): VercelSandboxCommand {
  const process = local().start(cmd, args, options)
  const writer = process.stdin?.getWriter()
  const output = (type: "stderr" | "stdout") => process.events.map(event => event.type === type ? event.data : "").join("")
  return {
    async closeStdin() {
      await writer?.close()
    },
    async kill() {
      process.kill()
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

export interface FakeVercelState {
  local: () => LocalMachine
  extended: number[]
  policies: unknown[]
  expirations: (number | undefined)[]
  snapshots: () => string | undefined
}

export function fakeVercelInstance(state: FakeVercelState, persistent: boolean): VercelSandboxInstance {
  const { local } = state
  return {
    async delete() {
      await local().reset()
    },
    domain: exposed => `http://127.0.0.1:${exposed}`,
    async snapshot(options = {}) {
      const snapshots = state.snapshots()
      if (!snapshots) throw new Error("The Vercel conformance snapshot folder is not set up.")
      const snapshotId = `snap_${randomUUID()}`
      state.expirations.push(options.expiration)
      await cp(local().root, join(snapshots, snapshotId), { recursive: true })
      if (!persistent) await local().reset()
      return { snapshotId }
    },
    async extendTimeout(milliseconds) {
      state.extended.push(milliseconds)
    },
    async updateNetworkPolicy(policy) {
      state.policies.push(policy)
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
        await write(local, path, contents)
      },
    },
    async mkDir(path) {
      await mkdir(local().path(path), { recursive: true })
    },
    async readFileToBuffer({ path }) {
      return await readFile(local().path(path)).catch(() => null)
    },
    async runCommand(options) {
      return command(local, options.cmd, options.args ?? [], options)
    },
    async stop() {
      if (!persistent) await local().reset()
    },
    async writeFiles(files) {
      for (const file of files) await write(local, file.path, file.content)
    },
  }
}
