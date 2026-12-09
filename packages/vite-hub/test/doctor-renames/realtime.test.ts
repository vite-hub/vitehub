import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: realtime", () => {
  it("reports the removed room functions", async () => {
    const files = {
      "server/api/rooms.ts": lines(
        "import { notifyRealtimeRoom, refreshRealtimeDocument, requestRealtimeRoom } from \"vite-hub/realtime/server\"",
        "export const rooms = async () => {",
        "  await notifyRealtimeRoom(\"docs\", \"a\", { saved: true })",
        "  await refreshRealtimeDocument(\"docs\", \"a\")",
        "  return requestRealtimeRoom(\"docs\", \"a\", { ping: true })",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(3).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("useRealtime(name).room(id).notify(body, { users })")
  })

  it("reports editor helpers imported from the root", async () => {
    expect(await codes(noRemovedApis, {
      "server/editor.ts": lines(
        "import { defineRealtimeEditor, realtimeMarkdownEditor } from \"vite-hub/realtime\"",
        "export const editor = defineRealtimeEditor(realtimeMarkdownEditor)",
      ),
    })).toEqual(Array(2).fill("VHUB0033"))
  })

  it("reports the handler wiring imported from the server export", async () => {
    expect(await codes(noRemovedApis, {
      "server/realtime-route.ts": lines(
        "import { createRealtimeHandler } from \"vite-hub/realtime/server\"",
        "import type { RealtimeBus } from \"vite-hub/realtime/server\"",
        "export const bus: RealtimeBus | undefined = undefined",
        "export default createRealtimeHandler({})",
      ),
    })).toEqual(Array(2).fill("VHUB0033"))
    expect(await codes(noRemovedApis, {
      "server/editor.ts": lines(
        "import { defineRealtimeEditor, realtimeMarkdownEditor } from \"vite-hub/realtime/editor\"",
        "import type { RealtimeBus } from \"vite-hub/realtime/bus\"",
        "export const bus: RealtimeBus | undefined = undefined",
        "export const editor = defineRealtimeEditor(realtimeMarkdownEditor)",
      ),
    })).toEqual([])
  })

  it.each(["vite-hub/realtime", "vite-hub/realtime/server"])("reports a room result used as a value from %s", async (source) => {
    expect(await codes(noRemovedApis, {
      "server/api/rooms.ts": lines(
        `import { useRealtime } from "${source}"`,
        "export const rooms = async () => {",
        "  const room = useRealtime(\"docs\").room(\"a\")",
        "  const sent = await room.notify({ saved: true })",
        "  return sent.delivered",
        "}",
      ),
    })).toEqual(["VHUB0033"])
  })

  it("accepts destructured room results", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/rooms.ts": lines(
        "import { useRealtime } from \"vite-hub/realtime/server\"",
        "export const rooms = async () => {",
        "  const [error, sent] = await useRealtime(\"docs\").room(\"a\").notify({ saved: true })",
        "  if (error) return 0",
        "  return sent.delivered",
        "}",
      ),
    })).toEqual([])
  })
})
