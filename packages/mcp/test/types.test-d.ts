import { expectTypeOf, it } from "vitest"

import { z } from "zod"

import { defineMcpHooks, defineMcpResource, defineMcpTool } from "../src/index.ts"

import type { H3Event } from "h3"
import type { McpMeta, McpRequest, McpToolCaller } from "../src/index.ts"

it("preserves resource inference but rejects the removed public key", () => {
  const resource = defineMcpResource({ uri: "test:resource", access: "public", handler: () => "ok" })
  expectTypeOf(resource.access).toEqualTypeOf<"public">()
  // @ts-expect-error Use access: "public" instead.
  defineMcpResource({ uri: "test:resource", public: true, handler: () => "ok" })
})

it("types the handler result from the output schema", () => {
  defineMcpTool({ description: "Sum.", output: z.object({ sum: z.number() }), handler: () => ({ sum: 1 }) })
  defineMcpTool({ description: "Sum.", output: z.object({ sum: z.number() }), handler: () => ({ content: [], structuredContent: { sum: 1 } }) })
  defineMcpTool({ description: "Sum.", output: z.object({ sum: z.number() }), handler: () => ({ content: [], isError: true as const }) })
  // @ts-expect-error A successful MCP result needs structured content when it has an output schema.
  defineMcpTool({ description: "Sum.", output: z.object({ sum: z.number() }), handler: () => ({ content: [] }) })
  // @ts-expect-error The result does not match the output schema.
  defineMcpTool({ description: "Sum.", output: z.object({ sum: z.number() }), handler: () => ({ sum: "one" }) })
})

it("types onRequest as a result or an error, and meta on the handler and onToolCall", () => {
  defineMcpHooks({
    onRequest: (request) => {
      expectTypeOf(request.method).toEqualTypeOf<string>()
      expectTypeOf(request.durationMs).toEqualTypeOf<number>()
      expectTypeOf(request.caller).toEqualTypeOf<McpToolCaller | undefined>()
      if (request.error) expectTypeOf(request.error).toEqualTypeOf<{ code: number, message: string }>()
      else expectTypeOf(request.result).toEqualTypeOf<Readonly<Record<string, unknown>>>()
    },
    onToolCall: (call) => {
      expectTypeOf(call.meta).toEqualTypeOf<McpMeta | undefined>()
    },
  })
  defineMcpTool({ description: "Meta.", handler: (_input, { meta }) => {
    expectTypeOf(meta).toEqualTypeOf<McpMeta | undefined>()
  } })
  // @ts-expect-error A request has a result or an error, not both.
  const both: McpRequest = { caller: undefined, durationMs: 1, error: { code: 1, message: "x" }, event: {} as H3Event, method: "ping", params: {}, result: {} }
  expectTypeOf(both).toBeObject()
})
