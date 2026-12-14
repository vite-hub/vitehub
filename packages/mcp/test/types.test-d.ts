import { expectTypeOf, it } from "vitest"

import { z } from "zod"

import { defineMcpResource, defineMcpTool } from "../src/index.ts"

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
