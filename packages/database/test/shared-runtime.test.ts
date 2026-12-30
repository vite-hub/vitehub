import { afterEach, expect, it, vi } from "vitest"

import { sharedRuntimeKey } from "../src/runtime/shared-runtime.ts"

afterEach(() => {
  vi.resetModules()
  vi.doUnmock("#vitehub/database/databases")
  Reflect.deleteProperty(globalThis, sharedRuntimeKey)
})

async function loadCopy(databases: () => Promise<unknown>) {
  vi.resetModules()
  vi.doMock("#vitehub/database/databases", databases)
  const registry = await import("../src/runtime/registry.ts")
  return { useDatabase: registry.useDatabase as unknown as (name: string) => { db: unknown } }
}

const appDb = { name: "the app's Database" }
const appCopy = () => loadCopy(async () => ({ default: { default: { db: appDb, relations: {}, schema: {} } } }))
const nodeCopy = () => loadCopy(() => import("../src/runtime/virtual-databases.ts"))

it("gives the copy without Databases the Databases of the app's copy", async () => {
  const node = await nodeCopy()
  expect(() => node.useDatabase("default")).toThrow(expect.objectContaining({ code: "DATABASE_NOT_FOUND" }))

  const app = await appCopy()
  expect(app.useDatabase("default").db).toBe(appDb)
  expect(node.useDatabase("default").db).toBe(appDb)
})

it("keeps the Databases of a copy that has its own", async () => {
  await appCopy()
  const other = { name: "another build's Database" }
  const own = await loadCopy(async () => ({ default: { default: { db: other, relations: {}, schema: {} } } }))
  expect(own.useDatabase("default").db).toBe(other)
})

it("reuses the lookup for a stable runtime and updates when the shared runtime changes", async () => {
  const firstDb = { name: "first" }
  const secondDb = { name: "second" }
  const node = await nodeCopy()
  const stable = { configured: new Set(["default"]), databases: { default: { db: firstDb, relations: {}, schema: {} } } }
  Reflect.set(globalThis, sharedRuntimeKey, () => stable)

  expect(node.useDatabase("default").db).toBe(firstDb)
  expect(node.useDatabase("default").db).toBe(firstDb)

  Reflect.set(globalThis, sharedRuntimeKey, () => ({
    configured: new Set(["default"]),
    databases: { default: { db: secondDb, relations: {}, schema: {} } },
  }))
  expect(node.useDatabase("default").db).toBe(secondDb)
})
