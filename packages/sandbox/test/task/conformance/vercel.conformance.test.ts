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

function local(): LocalMachine {
  if (!machine) throw new Error("The Vercel conformance machine is not set up.")
  return machine
}

async function create(options: VercelSandboxCreateOptions) {
  if (options.source?.type === "snapshot" && snapshots) {
    await local().reset()
    await cp(join(snapshots, options.source.snapshotId), local().root, { force: true, recursive: true })
  }
  return fakeVercelInstance({ local, extended: [], policies: [], expirations: [], snapshots: () => snapshots }, options.persistent === true)
}

defineSandboxTaskConformance({
  name: "vercel",
  capabilities,
  async setup() {
    machine = await LocalMachine.create(["/workspace", "/home"])
    snapshots = await mkdtemp(join(tmpdir(), "vitehub-vercel-task-snapshots-"))
  },
  config: () => ({ driver: "vercel" }),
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
