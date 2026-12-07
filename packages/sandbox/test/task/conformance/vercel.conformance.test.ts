import { capabilities } from "../../../src/drivers/vercel.ts"
import { resolveVercelSandbox } from "../../../src/internal/vercel.ts"
import { resolveVercelTaskSandbox } from "../../../src/task/runtime/providers/vercel.ts"
import { fakeVercelInstance } from "../../conformance/fake-vercel.ts"
import { LocalMachine } from "../../conformance/machine.ts"
import { defineSandboxTaskConformance } from "./spec.ts"

let machine: LocalMachine | undefined

function local(): LocalMachine {
  if (!machine) throw new Error("The Vercel conformance machine is not set up.")
  return machine
}

defineSandboxTaskConformance({
  name: "vercel",
  capabilities,
  async setup() {
    machine = await LocalMachine.create(["/workspace", "/home"])
  },
  config: () => ({ driver: "vercel" }),
  async resolve() {
    const provider = await resolveVercelTaskSandbox({ local: {}, provider: { driver: "vercel", token: "conformance-token", teamId: "team_conformance", projectId: "prj_conformance" } })
    const create = async () => fakeVercelInstance({ local, extended: [], policies: [], expirations: [], snapshots: () => undefined }, false)
    return { ...provider, resolveSandbox: async requirements => await resolveVercelSandbox({ create }, requirements) }
  },
  async teardown() {
    await machine?.dispose()
    machine = undefined
  },
})
