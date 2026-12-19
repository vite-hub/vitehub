import { expect, it, onTestFinished, vi } from "vitest"

import createDatabaseKVDriver from "../src/runtime/database.ts"
import { deferred } from "./fixtures/setup.ts"

it.each(["setItem", "setIfAbsentItem", "incrementItem"] as const)("does not block %s on expiry cleanup", async (operation) => {
  const blocked = deferred()
  let sweep: Promise<void> | undefined
  onTestFinished(async () => {
    blocked.resolve()
    await sweep
  })
  const query = vi.fn(async (sql: string) => {
    if (sql.startsWith("delete from")) {
      sweep = blocked.promise
      await blocked.promise
    }
    return [{ value: "1", key: "key" }]
  })
  const driver = createDatabaseKVDriver({ driver: "database", database: "default", namespace: "test" }, async () => ({ dialect: "sqlite", query }))
  if (operation === "setItem") await driver.setItem!("key", "value", {})
  else if (operation === "setIfAbsentItem") expect(await driver.setIfAbsentItem!("key", "value", 30)).toBe(true)
  else expect(await driver.incrementItem!("key", 30)).toBe(1)
  expect(sweep).toBeDefined()
})
