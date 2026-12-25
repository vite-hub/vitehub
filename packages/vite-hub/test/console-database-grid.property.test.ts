// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import fc from "fast-check"
import { expect, it } from "vitest"

import { hostileKey, propertyRuns } from "../../internal/test-utils/property"
import Grid from "../src/console/runtime/components/console-database-grid.vue"

it("reads dotted Drizzle keys literally for values and SQL NULL (#6937)", () => {
  fc.assert(fc.property(hostileKey, (suffix) => {
    const key = `contact.${suffix}`
    const wrapper = mount(Grid, {
      props: {
        cellMenu: () => [],
        columns: [{ key, name: "email", primary: false, type: "text" }],
        rows: [{ [key]: "ada@example.com" }, { [key]: null }],
        direction: "asc", emptyText: "", loading: false, numericColumns: new Set<string>(), sort: "",
      },
      global: { stubs: { Icon: true } },
    })
    try {
      expect(wrapper.findAll("td").map(cell => cell.text())).toEqual(["ada@example.com", "NULL"])
      expect(wrapper.get("td button").attributes("aria-label")).toBe("View row ada@example.com")
    }
    finally { wrapper.unmount() }
  }), propertyRuns())
})
