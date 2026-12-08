import { describe, expectTypeOf, it } from "vitest"

import { useSource, defineSource, splitSource, glob } from "../src/index.ts"

describe("splitSource() types", () => {
  it("infers part keys, data, and file methods", async () => {
    const pages = defineSource({
      name: "pages",
      async getKeys() { return ["a.md" as const] },
      async getItem(key: "a.md") { return { key, content: "# A" } },
    })
    const sections = useSource(splitSource({
      source: pages,
      split: item => [{ key: "intro", data: { title: String(item.content) } }],
    }))
    const [error, section] = await sections.get("a.md#intro")
    if (error) return
    expectTypeOf(section.key).toEqualTypeOf<`a.md#${string}`>()
    expectTypeOf(section.data).toEqualTypeOf<{ title: string }>()
    // @ts-expect-error A part key starts with a parent key.
    void sections.get("b.md#intro")

    const blocks = useSource(splitSource({
      source: glob({ include: "**/*.md" }),
      split: item => [{ key: "first", content: String(item.content) }],
    }))
    expectTypeOf((await blocks.read("a.md#first"))[1]).toEqualTypeOf<string | undefined>()
  })
})
