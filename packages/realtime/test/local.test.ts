import { effectScope } from "vue"
import { expect, it, vi } from "vitest"
import { useRealtimeTiptap } from "../src/vue.ts"

it("syncs fields, content and presence only in the same local room, without a socket or server saves", async () => {
  const socket = vi.fn()
  vi.stubGlobal("window", {})
  vi.stubGlobal("WebSocket", socket)
  const scope = effectScope()
  try {
    const join = (name: string, path = "plan.md") => scope.run(() => useRealtimeTiptap("notes", path, { identity: { id: name, name }, local: true }))!
    const maya = join("Maya")
    maya.fields.value!.set("title", "Lisbon")
    const leo = join("Leo")
    const other = join("Sam", "ideas.md")
    expect(leo.fields.value!.get("title")).toBe("Lisbon")
    leo.document.value!.getText("text").insert(0, "Friday")
    expect(maya.document.value!.getText("text").toString()).toBe("Friday")
    expect(maya.people.value.map(person => person.name).sort()).toEqual(["Leo", "Maya"])
    expect(other.fields.value!.has("title")).toBe(false)
    expect(leo.synced.value).toBe(true)
    expect((await maya.save())[0]?.code).toBe("REALTIME_DISABLED")
    expect(socket).not.toHaveBeenCalled()
    leo.destroy()
    expect(maya.people.value.map(person => person.name)).toEqual(["Maya"])
  }
  finally {
    scope.stop()
    vi.unstubAllGlobals()
  }
})
