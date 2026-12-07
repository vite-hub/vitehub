import { describe, expect, it } from "vitest"

import * as root from "../src/index.ts"

describe("root exports", () => {
  it("keeps media helpers and host config off the root", () => {
    expect(Object.keys(root).sort()).toEqual(["blob", "detectContentType", "ensureBlob", "file", "image"])
  })
})
