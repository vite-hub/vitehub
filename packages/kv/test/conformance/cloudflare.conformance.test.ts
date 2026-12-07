import { Miniflare } from "miniflare"

import { setActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { cloudflareCapabilities } from "../../src/capabilities.ts"
import { createHostedKVStorage } from "../../src/runtime/hosted-storage.ts"
import { defineKVConformance } from "./spec.ts"

const bindings = { one: "KV_ONE", two: "KV_TWO" } as const
const worker = new Miniflare({
  compatibilityDate: "2026-07-30",
  kvNamespaces: Object.values(bindings),
  modules: true,
  script: "export default { fetch: () => new Response('') }",
})
setActiveCloudflareEnv({
  [bindings.one]: await worker.getKVNamespace(bindings.one),
  [bindings.two]: await worker.getKVNamespace(bindings.two),
})

defineKVConformance({
  capabilities: cloudflareCapabilities,
  driver: "cloudflare",
  async open(name) {
    return createHostedKVStorage({ store: { binding: bindings[name], driver: "cloudflare" } })
  },
  async teardown() {
    setActiveCloudflareEnv(undefined)
    await worker.dispose()
  },
})
