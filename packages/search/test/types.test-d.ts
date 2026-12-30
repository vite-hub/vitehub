import { describe, expectTypeOf, it } from "vitest"

import { defineSearch } from "../src/index.ts"
import { rebuildSearch } from "../src/runtime.ts"

import type { SearchIndex, SearchRebuildCursor, SearchRebuildResult, SearchRow } from "../src/index.ts"

type Fields = readonly ["title", "text"]

describe("search types", () => {
  it("lets a row leave out a field or set it to null", () => {
    const definition = defineSearch({
      fields: ["title", "text"],
      rows: () => [{ id: "1", title: "Only a title" }, { id: "2", text: null }, { id: "3" }],
    })
    expectTypeOf(definition.fields).toEqualTypeOf<readonly ["title", "text"]>()
    expectTypeOf<{ id: string }>().toExtend<SearchRow<Fields>>()
    expectTypeOf<{ id: string, title: null }>().toExtend<SearchRow<Fields>>()
    expectTypeOf<SearchIndex<Fields>["put"]>().parameter(0).toEqualTypeOf<SearchRow<Fields>>()
  })

  it("refuses a row without an id, a field that is not a string or null, and a field that the index does not have", () => {
    const index = {} as SearchIndex<Fields>
    // @ts-expect-error A row needs its id.
    index.put({ title: "No id" })
    // @ts-expect-error A field holds a string or null.
    index.put({ id: "1", title: 3 })
    // @ts-expect-error The index has no field `body`.
    index.put({ id: "1", body: "Text" })
  })

  it("takes the cursor of an incomplete rebuild in the next call", () => {
    expectTypeOf<SearchRebuildResult["next"]>().toEqualTypeOf<SearchRebuildCursor | undefined>()
    expectTypeOf(rebuildSearch).parameter(1).toEqualTypeOf<SearchRebuildCursor | undefined>()
  })
})
