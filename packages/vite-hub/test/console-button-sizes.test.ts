import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const components = new URL("../src/console/runtime/components/", import.meta.url)
const styles = readFileSync(new URL("../src/console/runtime/client/button.css", import.meta.url), "utf8")
const buttonTag = /<(Button|RouterLink|a|button)((?:\s+[^\s=>"]+(?:="[^"]*")?)*)\s*\/?>/g

function buttonSizes(): Map<string, string[]> {
  const sizes = new Map<string, string[]>()
  for (const file of readdirSync(components).filter(name => name.endsWith(".vue"))) {
    for (const [, tag, attrs] of readFileSync(new URL(file, components), "utf8").matchAll(buttonTag)) {
      if (tag !== "Button" && !attrs.includes('data-slot="button"')) continue
      const size = /\sdata-size="([^"]+)"/.exec(attrs)?.[1]
      if (size) sizes.set(size, [...sizes.get(size) ?? [], file])
    }
  }
  return sizes
}

describe("Console button sizes", () => {
  it("styles every size that a Console button uses", () => {
    const sizes = buttonSizes()
    expect([...sizes.keys()]).toEqual(expect.arrayContaining(["xs", "sm", "md", "lg"]))
    const unstyled = [...sizes].filter(([size]) => !styles.includes(`[data-slot="button"][data-size="${size}"]:not(.ui-sdk *) {`))
    expect(unstyled).toEqual([])
  })
})
