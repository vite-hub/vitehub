import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const components = join(import.meta.dirname, "../src/console/runtime/components")

describe("Console components that draw a Button", () => {
  it("import it, so the button gets the Console button styles", () => {
    const missing = readdirSync(components)
      .filter(file => file.endsWith(".vue"))
      .filter((file) => {
        const source = readFileSync(join(components, file), "utf8")
        return /<Button[\s>]/.test(source) && !/import\s*\{[^}]*\bButton\b[^}]*\}\s*from/.test(source)
      })
    expect(missing).toEqual([])
  })
})
