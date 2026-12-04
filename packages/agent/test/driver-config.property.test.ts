import fc from "fast-check"
import { cloudflare, defineAiGateway, emulate } from "@vite-hub/gateways"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { chatTriggerHistoryImages, withDriverTriggerHistoryDefaults } from "../src/chat-message-input.ts"
import { assertAgentDriverGatewaySupports } from "../src/internal/agent-gateway.ts"

import type { AgentChatTriggerHistory } from "../src/types.ts"

const driverKind = fc.constantFrom<unknown>("provider", "model", "run", "", undefined, null, 4)

const threadWindow = fc.record({
  maxAgeMs: fc.option(fc.nat({ max: 10_000_000 }), { nil: undefined }),
  maxImages: fc.option(fc.integer({ min: -3, max: 12 }), { nil: undefined }),
  maxMessages: fc.integer({ min: 1, max: 50 }),
  source: fc.constant("thread" as const),
})

const triggerHistory = fc.oneof<[fc.Arbitrary<AgentChatTriggerHistory | undefined>, ...Array<fc.Arbitrary<AgentChatTriggerHistory | undefined>>]>(
  fc.constant(undefined),
  fc.constant("none" as const),
  threadWindow,
)

describe("withDriverTriggerHistoryDefaults() properties", () => {
  it("gives a provider Driver 4 history images unless maxImages is set, and every other Driver 0 (#5051)", () => {
    fc.assert(fc.property(driverKind, triggerHistory, fc.string({ maxLength: 4 }), (kind, history, tag) => {
      const options = { tag, triggerHistory: history }
      const before = structuredClone(options)
      const effective = withDriverTriggerHistoryDefaults(options, kind)
      expect(options).toEqual(before)
      expect(effective).toMatchObject({ tag })
      const images = chatTriggerHistoryImages(effective?.triggerHistory).maxImages
      if (history === undefined || history === "none") expect(images).toBe(0)
      else if (history.maxImages !== undefined) expect(images).toBe(Math.max(0, history.maxImages))
      else expect(images).toBe(kind === "provider" ? 4 : 0)
      expect(withDriverTriggerHistoryDefaults(effective, kind)).toEqual(effective)
    }), propertyRuns())
  })
})

const harnessRoutes = {
  "claude-code": "claude-code",
  codex: "codex",
  gemini: "gemini",
  opencode: "openai-compatible",
  pi: "openai-compatible",
} as const

const routeNames = ["claude-code", "codex", "gemini", "openai-compatible"] as const

describe("assertAgentDriverGatewaySupports() properties", () => {
  it("serves a Driver from a gateway that has its route, and names an AI SDK only gateway as the reason when it has the route but only serves models (#5597)", () => {
    const gateway = fc.oneof(
      fc.subarray([...routeNames], { minLength: 1 }).map(routes => ({
        definition: defineAiGateway({ baseURL: Object.fromEntries(routes.map(route => [route, "https://gateway.example.com"])) as Record<(typeof routeNames)[number], string>, apiKey: "k", name: "custom" }),
        routes,
        sdkOnly: false,
      })),
      fc.constant({ definition: cloudflare({ accountId: "acct", gatewayId: "gw", providerApiKey: "k", typesafeApiKey: "t" } as never), routes: ["openai-compatible"] as string[], sdkOnly: true }),
      fc.constant({ definition: emulate(), routes: ["claude-code", "openai-compatible"] as string[], sdkOnly: true }),
    )
    fc.assert(fc.property(gateway, fc.constantFrom(...Object.keys(harnessRoutes) as Array<keyof typeof harnessRoutes>), ({ definition, routes, sdkOnly }, driver) => {
      const has = routes.includes(harnessRoutes[driver])
      const run = () => assertAgentDriverGatewaySupports(definition as never, driver)
      if (has && !sdkOnly) {
        expect(run()).toBeDefined()
        return
      }
      const error = (() => {
        try {
          run()
        }
        catch (thrown) {
          return thrown
        }
        throw new Error("assertAgentDriverGatewaySupports() did not throw.")
      })()
      expect(error).toMatchObject({ code: "AGENT_R0976", message: expect.stringContaining(`${driver} Driver`) })
      const message = String(Reflect.get(Object(error), "message"))
      if (has) expect(message).toContain("serves AI SDK models only")
      else expect(message).toContain("Set baseURL[")
    }), propertyRuns())
  })
})
