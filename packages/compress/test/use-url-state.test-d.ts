import type { StandardSchemaV1 } from "@standard-schema/spec"
import * as v from "valibot"
import { describe, expectTypeOf, it } from "vitest"
import type { Ref } from "vue"

import { decodeUrlState, encodeUrlState, useUrlState, type UseUrlStateOptions } from "../src/vue.ts"

describe("useUrlState types", () => {
  it("pins options, codec functions, return Ref<T>, and schema inference", () => {
    expectTypeOf(encodeUrlState).toEqualTypeOf<(value: unknown) => string>()
    expectTypeOf(decodeUrlState).toEqualTypeOf<(text: string | null | undefined, options?: { maxBytes?: number }) => unknown>()

    expectTypeOf<UseUrlStateOptions<{ page: number }>>().toEqualTypeOf<{
      debounce?: number
      hash?: boolean
      history?: "push" | "replace"
      migrate?: (raw: string) => unknown
      schema?: StandardSchemaV1<unknown, { page: number }>
    }>()

    const plain = useUrlState("filters", { page: 1, tag: "vue" })
    expectTypeOf(plain).toEqualTypeOf<Ref<{ page: number, tag: string }>>()

    const schema = v.object({
      page: v.number(),
      sort: v.picklist(["asc", "desc"]),
    })
    const validated = useUrlState("filters", { page: 1, sort: "asc" }, { schema })
    expectTypeOf(validated).toEqualTypeOf<Ref<{ page: number, sort: "asc" | "desc" }>>()
  })
})
