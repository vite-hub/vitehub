import { testCapabilities } from "../result.ts"

const isolations = { cloudflare: "provider", local: "trusted-host" } as const

export function attachContext(name: keyof typeof isolations, liveHandoff: boolean, sessionId = "public-id") {
  return {
    driver: { capabilities: testCapabilities({ liveHandoff }), features: { liveHandoff }, isolation: isolations[name], name },
    sessionId,
  }
}
