import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createWasmSqliteClient } from "../src/runtime/sqlite-wasm.ts"
import { autoClose, tempDir } from "./support/temp.ts"

const sqliteWasm = vi.hoisted(() => ({ failures: 1 }))

vi.mock("@sqlite.org/sqlite-wasm", async (importOriginal) => {
  if (sqliteWasm.failures > 0) {
    sqliteWasm.failures--
    throw new Error("transient SQLite WASM import failure")
  }
  return await importOriginal()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("createWasmSqliteClient", () => {
  it("loads SQLite WASM again on the next query after a failed load", async () => {
    const dir = await tempDir("vitehub-sqlite-wasm-retry-")
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const client = autoClose(createWasmSqliteClient({ url: `file:${join(dir, "app.sqlite")}` }))

    await expect(client.execute("SELECT 1 AS one")).rejects.toThrow()
    await expect(client.execute("SELECT 1 AS one")).resolves.toMatchObject({ rows: [{ one: 1 }] })
  })
})
