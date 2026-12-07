import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { capabilities } from "../../src/drivers/vercel.ts"
import { fakeVercelInstance } from "./fake-vercel.ts"
import { LocalMachine } from "./machine.ts"
import { defineSandboxConformance } from "./spec.ts"

import type { VercelSandboxCreateOptions } from "../../src/drivers/vercel.ts"

const port = 38417
let machine: LocalMachine | undefined
let created: VercelSandboxCreateOptions | undefined
let extended: number[] = []
let policies: unknown[] = []
let expirations: (number | undefined)[] = []
let snapshots: string | undefined

function local(): LocalMachine {
  if (!machine) throw new Error("The Vercel conformance machine is not set up.")
  return machine
}

defineSandboxConformance({
  name: "vercel",
  column: "Vercel",
  capabilities,
  port,
  async setup() {
    extended = []
    policies = []
    expirations = []
    machine = await LocalMachine.create(["/workspace", "/home"])
    snapshots = await mkdtemp(join(tmpdir(), "vitehub-vercel-snapshots-"))
  },
  driver() {
    return {
      kind: "vercel",
      create: async (options) => {
        created = options
        if (options.source?.type === "snapshot" && snapshots) {
          await local().reset()
          await cp(join(snapshots, options.source.snapshotId), local().root, { force: true, recursive: true })
        }
        return fakeVercelInstance({ local, extended, policies, expirations, snapshots: () => snapshots }, options.persistent === true)
      },
      ports: [port],
    }
  },
  extended: () => extended,
  networkPolicies: () => policies,
  snapshotExpirations: () => expirations,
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
    if (snapshots) await rm(snapshots, { force: true, recursive: true })
    snapshots = undefined
  },
})
