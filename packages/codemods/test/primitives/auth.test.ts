import { describe, expect, it } from "vitest"

import { planPrimitives } from "../../src/primitives/index.ts"

describe("primitives: auth", () => {
  it("renames requireCaller to checkCaller when the result is destructured", () => {
    const code = [
      "import { requireCaller } from \"vite-hub/auth/server\"",
      "export default defineEventHandler(async (event) => {",
      "  const [error, caller] = await requireCaller(event)",
      "  if (error) throw error",
      "  return caller",
      "})",
      "",
    ].join("\n")
    expect(planPrimitives("server/api/me.get.ts", code)?.after).toBe(code.replaceAll("requireCaller", "checkCaller"))
  })

  it("keeps requireCaller for the other calls and adds checkCaller", () => {
    const code = [
      "import { requireAuth, requireCaller } from \"vite-hub/auth/server\"",
      "export async function both(event: Event) {",
      "  const [error] = await requireCaller(event)",
      "  const caller = await requireCaller(event)",
      "  return [error, caller]",
      "}",
      "",
    ].join("\n")
    expect(planPrimitives("server/utils/caller.ts", code)?.after).toBe([
      "import { requireAuth, requireCaller, checkCaller } from \"vite-hub/auth/server\"",
      "export async function both(event: Event) {",
      "  const [error] = await checkCaller(event)",
      "  const caller = await requireCaller(event)",
      "  return [error, caller]",
      "}",
      "",
    ].join("\n"))
  })

  it("reuses an existing checkCaller import and leaves a plain requireCaller alone", () => {
    const tuple = [
      "import { checkCaller, requireCaller } from \"vite-hub/auth/server\"",
      "export const read = async (event: Event) => (await checkCaller(event), (await requireCaller(event)))",
      "export const old = async (event: Event) => {",
      "  const [error] = await requireCaller(event)",
      "  return error",
      "}",
      "",
    ].join("\n")
    expect(planPrimitives("server/utils/caller.ts", tuple)?.after).toContain("const [error] = await checkCaller(event)")
    const plain = "import { requireCaller } from \"vite-hub/auth/server\"\nexport const read = (event: Event) => requireCaller(event)\n"
    expect(planPrimitives("server/utils/plain.ts", plain)).toBeUndefined()
  })

  it("lists a call when another checkCaller is in scope", () => {
    const code = [
      "import { requireCaller } from \"vite-hub/auth/server\"",
      "import { checkCaller } from \"./local.ts\"",
      "export const read = async (event: Event) => {",
      "  const [error] = await requireCaller(event)",
      "  return [error, checkCaller]",
      "}",
      "",
    ].join("\n")
    const planned = planPrimitives("server/utils/caller.ts", code)
    expect(planned?.after).toBeUndefined()
    expect(planned?.followUps).toEqual([{ line: 4, message: expect.stringContaining("change it by hand") }])
  })
})
