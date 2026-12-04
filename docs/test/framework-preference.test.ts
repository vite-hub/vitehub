import { afterEach, describe, expect, it, vi } from "vitest"

import { migrateSavedFramework } from "../app/utils/framework"

afterEach(() => vi.unstubAllGlobals())

describe("saved framework migration", () => {
  it.each([
    [undefined, "0", "Nuxt", "0"],
    [undefined, "1", "Vite", "1"],
    [undefined, "2", "Vite", "1"],
    ["unknown", "1", "Vite", "1"],
    ["Nitro", undefined, "Vite", undefined],
    ["Nuxt", "2", "Nuxt", "1"],
    ["Vite", "0", "Vite", "0"],
    [undefined, undefined, undefined, undefined],
  ])("migrates the Comark label %s and legacy index %s", (label, index, expectedLabel, expectedIndex) => {
    const storage = new Map<string, string>()
    if (label !== undefined) storage.set("comark-tabs:framework", label)
    if (index !== undefined) storage.set("tabs-framework", index)
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    })

    migrateSavedFramework()

    expect(storage.get("comark-tabs:framework")).toBe(expectedLabel)
    expect(storage.get("tabs-framework")).toBe(expectedIndex)
  })
})
