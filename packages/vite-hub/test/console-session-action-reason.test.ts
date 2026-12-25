import { describe, expect, it } from "vitest"

import Actions from "../src/console/runtime/components/console-session-actions.vue"
import { mountHeadless } from "./support/console-harness.ts"

describe("Console session rerun reason", () => {
  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])("uses a safe fallback for unknown reason %s", (reason) => {
    const { state } = mountHeadless<{ rerunLabel: string }>(Actions, {
      agent: "support", agentsBase: "/agents", apiBase: "/api", deletable: false,
      id: "run-1", rerun: { available: false, reason },
    })
    expect(state.rerunLabel).toBe("Rerun is unavailable for this session")
  })
})
