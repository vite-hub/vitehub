import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { resolveVercelSandbox } from "../../../src/internal/vercel.ts"
import { vercelTaskCapabilities as capabilities } from "../../../src/task/capabilities.ts"
import { resolveVercelTaskSandbox } from "../../../src/task/runtime/providers/vercel.ts"
import { fakeVercelInstance } from "../../conformance/fake-vercel.ts"
import { LocalMachine } from "../../conformance/machine.ts"
import { defineSandboxTaskConformance } from "./spec.ts"

import type { VercelSandboxCreateOptions } from "../../../src/drivers/vercel.ts"

let machine: LocalMachine | undefined
let snapshots: string | undefined
let beforeHandler: (() => void) | undefined

function local(): LocalMachine {
  if (!machine) throw new Error("The Vercel conformance machine is not set up.")
  return machine
}

async function create(options: VercelSandboxCreateOptions) {
  if (options.source?.type === "snapshot" && snapshots) {
    await local().reset()
    await cp(join(snapshots, options.source.snapshotId), local().root, { force: true, recursive: true })
  }
  const instance = fakeVercelInstance({ local, extended: [], policies: [], expirations: [], snapshots: () => snapshots }, options.persistent === true)
  const fs = instance.fs!
  return {
    ...instance,
    async runCommand(options: Parameters<typeof instance.runCommand>[0]) {
      if (beforeHandler && options.args?.[1]?.includes("/input.json'")) {
        const callback = beforeHandler
        beforeHandler = undefined
        callback()
        options.signal?.throwIfAborted()
      }
      return await instance.runCommand(options)
    },
    fs: {
      ...fs,
      async writeFile(path: string, contents: Uint8Array) {
        const mapped = /^\/tmp\/vitehub-sandbox-task\/[^/]+\/entry\.mjs$/.test(path)
          ? Buffer.from(local().rewrite(new TextDecoder().decode(contents)))
          : contents
        await fs.writeFile(path, mapped)
      },
    },
  }
}

defineSandboxTaskConformance({
  name: "vercel",
  capabilities,
  async setup() {
    machine = await LocalMachine.create(["/workspace", "/home", "/tmp/vitehub-sandbox-task"])
    snapshots = await mkdtemp(join(tmpdir(), "vitehub-vercel-task-snapshots-"))
  },
  config: () => ({ driver: "vercel" }),
  beforeNextHandler(callback) {
    beforeHandler = callback
  },
  async resolve() {
    const provider = await resolveVercelTaskSandbox({ local: {}, provider: { driver: "vercel", token: "conformance-token", teamId: "team_conformance", projectId: "prj_conformance" } })
    return {
      ...provider,
      resolveSandbox: async (requirements, snapshot) => await resolveVercelSandbox({ create, ...(snapshot === undefined ? {} : { source: { type: "snapshot", snapshotId: snapshot } }) }, requirements),
    }
  },
  async teardown() {
    await machine?.dispose()
    machine = undefined
    if (snapshots) await rm(snapshots, { force: true, recursive: true })
    snapshots = undefined
  },
})
