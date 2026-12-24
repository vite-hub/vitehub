import { nextTick } from "vue"
import { describe, expect, it, onTestFinished, vi } from "vitest"

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("../src/console/runtime/client/request", () => ({ requestConsole: mocks.request }))
vi.mock("../src/console/runtime/components/console-frame.vue", () => ({ default: {} }))
vi.mock("../src/console/runtime/components/console-search.vue", () => ({ default: {} }))

import Database from "../src/console/runtime/components/console-database.vue"
import type { ConsoleDatabase, ConsoleDatabaseRowField } from "../src/console/runtime/components/console-database-model"
import { memoryRouter, mountHeadless } from "./support/console-harness.ts"

interface DatabaseState {
  filter: string
  sort: string
  direction: string
  offset: number
  loading: boolean
  paged: boolean
  database: ConsoleDatabase
  tableRows: Array<Record<string, string>>
  rowOpen: boolean
  rowFields: ConsoleDatabaseRowField[]
  selectRow: (index: number) => void
  setSort: (value: string) => void
  toggleDirection: () => void
  movePage: (delta: -1 | 1) => void
  loadDatabase: () => Promise<void>
  openTable: (name: string) => Promise<void>
}

async function mountDatabase(path = "/databases/main/users", total = 200) {
  mocks.request.mockReset().mockImplementation(async (_url, { query }) => ({
    database: "main", databases: ["main"], direction: query.direction,
    limit: 50, offset: query.offset, total, search: query.search ?? "",
    table: query.table, relationships: [], rows: query.offset < total ? [{ id: { kind: "text", value: `${query.search ?? "all"}:${query.offset}` } }] : [],
    tables: ["users", "orders"].map(name => ({ name, columns: [{ key: "id", name: "id", type: "integer" }] })),
  }))
  const router = await memoryRouter([
    { name: "vitehub-console-databases", path: "/databases/:database/:table?", component: {} },
  ], path)
  const { state } = mountHeadless<DatabaseState>(Database, {
    agentsBase: "/agents", databaseBase: "/database", definitionsBase: "/definitions",
    kvBase: "/kv", searchBase: "/search", sectionsBase: "/sections", view: "data",
  }, { plugins: [router] })
  await nextTick()
  return { router, state }
}

describe("Console database table selection", () => {
  it.each([[8, 0], [120, 100], [0, 0]])("recovers a stale offset with %i rows", async (total, lastOffset) => {
    const { state } = await mountDatabase("/databases/main/users?offset=500", total)
    await vi.waitFor(() => expect(state.database.offset).toBe(500))
    expect(state.paged).toBe(true)
    expect(state.tableRows).toEqual([])
    state.movePage(-1)
    await vi.waitFor(() => expect(state.database.offset).toBe(lastOffset))
    expect(state.tableRows).toEqual(total ? [{ id: `all:${lastOffset}` }] : [])
    expect(state.paged).toBe(total > 50)
  })

  it("clears the previous database while the new default table loads", async () => {
    const { router, state } = await mountDatabase()
    const previous = { ...state.database, databases: ["main", "other"] }
    let complete!: (value: unknown) => void
    mocks.request.mockResolvedValueOnce({ ...previous, database: "other", table: undefined, rows: [] })
      .mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    await router.push("/databases/other")
    await vi.waitFor(() => expect(router.currentRoute.value.params.table).toBe("users"))
    expect(state.database).toBeUndefined()
    expect(state.tableRows).toEqual([])
    expect(state.loading).toBe(true)
    complete({ ...previous, database: "other", rows: [{ id: { kind: "text", value: "other" } }] })
    await vi.waitFor(() => expect(state.tableRows).toEqual([{ id: "other" }]))
  })

  it.each(["users", "orders"])("keeps controls consistent when selecting %s", async (table) => {
    const { state } = await mountDatabase()
    state.filter = "alice"
    state.sort = "id"
    state.direction = "desc"
    state.offset = 50
    await vi.waitFor(() => expect(state.tableRows).toEqual([{ id: "alice:50" }]))
    await state.openTable(table)
    await nextTick()
    if (table === "users") {
      expect(state.filter).toBe("alice")
      expect(state.database.search).toBe("alice")
      expect(state.sort).toBe("id")
      expect(state.direction).toBe("desc")
      expect(state.offset).toBe(50)
      expect(state.tableRows).toEqual([{ id: "alice:50" }])
      expect(mocks.request).toHaveBeenCalledTimes(2)
    }
    else {
      expect(state.filter).toBe("")
      expect(state.sort).toBe("")
      expect(state.offset).toBe(0)
      expect(state.tableRows).toEqual([{ id: "all:0" }])
      expect(mocks.request).toHaveBeenLastCalledWith("/database", expect.objectContaining({
        query: expect.objectContaining({ table: "orders", offset: 0, direction: "asc", search: undefined }),
      }))
    }
  })

  it.each(["refresh", "filter", "sort", "direction", "pagination"])("closes stale row details after %s replaces the rows", async (action) => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { state } = await mountDatabase()
    state.selectRow(0)
    expect(state.rowOpen).toBe(true)
    expect(state.rowFields.map(field => field.text)).toEqual(["all:0"])
    mocks.request.mockResolvedValueOnce({
      ...state.database,
      rows: [{ id: { kind: "text", value: "replacement" } }],
    })

    if (action === "refresh") await state.loadDatabase()
    else if (action === "filter") state.filter = "alice"
    else if (action === "sort") state.setSort("id")
    else if (action === "direction") state.toggleDirection()
    else state.movePage(1)
    await nextTick()
    await vi.advanceTimersByTimeAsync(250)

    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(state.tableRows).toEqual([{ id: "replacement" }])
    expect(state.rowOpen).toBe(false)
    expect(state.rowFields).toEqual([])
    state.selectRow(0)
    expect(state.rowOpen).toBe(true)
    expect(state.rowFields.map(field => field.text)).toEqual(["replacement"])
  })
})
