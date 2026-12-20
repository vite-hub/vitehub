// @vitest-environment happy-dom
import { Window } from "happy-dom"
import { createApp, h, nextTick, reactive } from "vue"
import { describe, expect, it } from "vitest"

import ConsoleDatabaseGrid from "../src/console/runtime/components/console-database-grid.vue"

const window = new Window()

type Sort = { sort: string, direction: "asc" | "desc" }

function render(initial: Partial<Sort & { loading: boolean, rows: Array<Record<string, string | null>>, selected: number }> = {}) {
  const props = reactive({
    cellMenu: () => [],
    columns: [
      { key: "id", name: "id", primary: true, type: "text" },
      { key: "seats", name: "seats", primary: false, type: "integer" },
      { key: "name", name: "name", primary: false, type: "text", foreignKey: { column: "name", table: "people" } },
    ],
    direction: "asc" as "asc" | "desc",
    emptyText: "This table has no rows yet.",
    loading: false,
    numericColumns: new Set(["seats"]),
    rows: [
      { id: "org_2", name: "Nova", seats: "12" },
      { id: "org_1", name: null, seats: "3" },
    ] as Array<Record<string, string | null>>,
    selected: undefined as number | undefined,
    sort: "",
    ...initial,
  })
  const selected: number[] = []
  const sorted: Sort[] = []
  const updates = { count: 0 }
  const root = window.document.createElement("div")
  window.document.body.append(root)
  const app = createApp({
    render: () => h(ConsoleDatabaseGrid, {
      ...props,
      onSelect: (index: number) => selected.push(index),
      onSort: (sort: string, direction: "asc" | "desc") => {
        sorted.push({ sort, direction })
        props.sort = sort
        props.direction = direction
      },
    }),
  })
  app.mixin({ updated: () => updates.count++ })
  app.mount(root)
  const headers = () => [...root.querySelectorAll("th")]
  const rows = () => [...root.querySelectorAll("tbody tr")]
  return { app, props, root, headers, rows, selected, sorted, updates }
}

describe("Console database grid", () => {
  it("keeps the server order and shows NULL as a marker", () => {
    const { app, rows } = render()
    expect(rows().map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent))).toEqual([
      ["org_2", "12", "Nova"],
      ["org_1", "3", "NULL"],
    ])
    expect(rows()[1]!.querySelectorAll("td")[2]!.querySelector(".italic")).not.toBeNull()
    expect(rows()[0]!.querySelectorAll("td")[1]!.classList.contains("text-right")).toBe(true)
    app.unmount()
  })

  it("names the primary key, the reference and the type in each header", () => {
    const { app, headers } = render()
    expect(headers().map(header => header.textContent)).toEqual(["idPrimary keytext", "seatsinteger", "nameReferences people.nametext"])
    expect(headers().map(header => header.getAttribute("title"))).toEqual([null, null, "References people.name"])
    app.unmount()
  })

  it("sorts by a header: ascending, then descending, then the default order", async () => {
    const { app, headers, rows, sorted } = render()
    expect(headers().map(header => header.getAttribute("aria-sort"))).toEqual(["none", "none", "none"])

    headers()[1]!.querySelector("button")!.click()
    await nextTick()
    expect(sorted.at(-1)).toEqual({ sort: "seats", direction: "asc" })
    expect(headers().map(header => header.getAttribute("aria-sort"))).toEqual(["none", "ascending", "none"])

    headers()[1]!.querySelector("button")!.click()
    await nextTick()
    expect(sorted.at(-1)).toEqual({ sort: "seats", direction: "desc" })
    expect(headers()[1]!.getAttribute("aria-sort")).toBe("descending")

    headers()[1]!.querySelector("button")!.click()
    await nextTick()
    expect(sorted.at(-1)).toEqual({ sort: "", direction: "asc" })
    expect(headers()[1]!.getAttribute("aria-sort")).toBe("none")

    expect(rows().map(row => row.querySelector("td")!.textContent)).toEqual(["org_2", "org_1"])
    app.unmount()
  })

  it("starts a new column ascending and shows a sort that the toolbar set", async () => {
    const { app, headers, props, sorted } = render({ sort: "id", direction: "desc" })
    expect(headers()[0]!.getAttribute("aria-sort")).toBe("descending")
    headers()[2]!.querySelector("button")!.click()
    await nextTick()
    expect(sorted).toEqual([{ sort: "name", direction: "asc" }])
    props.sort = "seats"
    props.direction = "desc"
    await nextTick()
    expect(headers().map(header => header.getAttribute("aria-sort"))).toEqual(["none", "descending", "none"])
    app.unmount()
  })

  it("selects a row by click, Enter, or Space and marks the open row", async () => {
    const { app, props, rows, selected, updates } = render()
    expect(rows().every(row => row.getAttribute("tabindex") === "0")).toBe(true)

    rows()[1]!.querySelector("td")!.click()
    rows()[0]!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }))
    rows()[1]!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: " " }))
    rows()[1]!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter", repeat: true }))
    expect(selected).toEqual([1, 0, 1])

    updates.count = 0
    props.selected = 1
    for (let step = 0; step < 20; step++) await Promise.resolve()
    const count = updates.count
    const marked = rows().map(row => row.getAttribute("aria-selected"))
    app.unmount()
    expect(marked).toEqual(["false", "true"])
    expect(count).toBe(3)
  })

  it("shows the empty text, and no empty text while rows load", async () => {
    const { app, props, root } = render({ rows: [] })
    expect(root.querySelector("tbody")!.textContent).toBe("This table has no rows yet.")
    expect(root.querySelector("table")!.hasAttribute("aria-busy")).toBe(false)
    props.loading = true
    await nextTick()
    expect(root.querySelector("tbody")!.textContent).toBe("")
    expect(root.querySelector("table")!.getAttribute("aria-busy")).toBe("true")
    expect(root.querySelector("thead")!.classList.contains("is-loading")).toBe(true)
    app.unmount()
  })

  it("opens a row from the button in its first cell, once", () => {
    const { app, rows, selected } = render()
    const button = rows()[1]!.querySelector("td")!.querySelector("button")!
    expect(button.getAttribute("aria-label")).toBe("View row org_1")
    expect(rows()[1]!.querySelectorAll("td button")).toHaveLength(1)
    button.click()
    expect(selected).toEqual([1])
    app.unmount()
  })
})
