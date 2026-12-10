import { capabilities } from "../../src/drivers/cloudflare.ts"
import { fakeDurableObject } from "./fake-cloudflare.ts"
import { LocalMachine } from "./machine.ts"
import { defineSandboxConformance } from "./spec.ts"

let machine: LocalMachine | undefined

function local(): LocalMachine {
  if (!machine) throw new Error("The Cloudflare conformance machine is not set up.")
  return machine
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
    const target = fakeDurableObject(local)
    return { kind: "cloudflare", namespace: { get: () => target, idFromName: name => name } }
  },
  async teardown() {
    await machine?.dispose()
    machine = undefined
  },
})
