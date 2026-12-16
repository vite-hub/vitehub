import * as v from "valibot"
import { expectTypeOf, it } from "vitest"
import { useConsole } from "vite-hub/console/vue"
import { defineOperation } from "vite-hub/operations"

it("infers the inputs and results of the project's server operations", () => {
  const list = defineOperation({ description: "List orders.", kind: "read", mcp: { catalog: true }, input: v.strictObject({ limit: v.optional(v.number(), 20) }), run: ({ limit }) => [{ id: limit }] })
  const cancel = defineOperation({ description: "Cancel one order.", kind: "write", mcp: { catalog: true }, report: (_output, { id }) => `Cancelled the order ${id}.`, input: v.strictObject({ id: v.number() }), run: async ({ id }) => id })
  const { call } = useConsole<{ "shop.list": typeof list, "shop.cancel": typeof cancel }>()
  expectTypeOf(call("shop.list")).toEqualTypeOf<Promise<{ id: number }[]>>()
  expectTypeOf(call("shop.list", {})).toEqualTypeOf<Promise<{ id: number }[]>>()
  expectTypeOf(call("shop.list", { limit: 10 })).toEqualTypeOf<Promise<{ id: number }[]>>()
  // @ts-expect-error Limits are numbers.
  call("shop.list", { limit: "string" })
  expectTypeOf(call("shop.cancel", { id: 1 })).toEqualTypeOf<Promise<number>>()
  expectTypeOf(call("other.list")).toEqualTypeOf<Promise<unknown>>()
  // @ts-expect-error The order id is required.
  call("shop.cancel")
  // @ts-expect-error Order ids are numbers.
  call("shop.cancel", { id: "string" })
})
