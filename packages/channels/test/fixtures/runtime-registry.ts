import { defineChannel } from "../../src/definition.ts"

import type { ChannelDefinitionRegistry, KnownChannelAdapter } from "../../src/types.ts"

export { enqueue, loadAgentChannel, store } from "../../src/runtime/empty-registry.ts"

export const adapters: Readonly<Record<string, KnownChannelAdapter>> = { "runtime-registry-webhook": "webhook" }

const registry: ChannelDefinitionRegistry = {
  "runtime-registry-webhook": async () => {
    const { webhook } = await import("../../src/adapters.ts")
    return defineChannel({ adapter: webhook({ signature: "bearer", secret: "TEST_WEBHOOK_SECRET" }) })
  },
}

export default registry
