import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { cloudflareTaskCapabilities as capabilities } from "../../../src/task/capabilities.ts"
import { resolveCloudflareTaskSandbox } from "../../../src/task/runtime/providers/cloudflare.ts"
import { fakeDurableObject } from "../../conformance/fake-cloudflare.ts"
import { LocalMachine } from "../../conformance/machine.ts"
import { defineSandboxTaskConformance } from "./spec.ts"

let machine: LocalMachine | undefined

function local(): LocalMachine {
  if (!machine) throw new Error("The Cloudflare conformance machine is not set up.")
  return machine
}

defineSandboxTaskConformance({
  name: "cloudflare",
  capabilities,
  async setup() {
    machine = await LocalMachine.create(["/workspace", "/home"])
  },
  config: () => ({ driver: "cloudflare" }),
  resolve: async () => await resolveCloudflareTaskSandbox({ local: {}, provider: { driver: "cloudflare" } }),
  async within(run) {
    const target = fakeDurableObject(local)
    return await runWithActiveCloudflareEnv({ SANDBOX: { get: () => target, idFromName: (name: string) => name } }, run)
  },
  async teardown() {
    await machine?.dispose()
    machine = undefined
  },
})
