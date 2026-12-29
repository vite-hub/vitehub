import { effectScope } from "vue"
import { expect, it, onTestFinished, vi } from "vitest"
import { useRealtimeTiptap } from "../src/vue.ts"

function localRoom() {
  const socket = vi.fn()
  vi.stubGlobal("window", {})
  vi.stubGlobal("WebSocket", socket)
  const scope = effectScope()
  onTestFinished(() => {
    scope.stop()
    vi.unstubAllGlobals()
  })
  const join = (name: string, path = "plan.md") => scope.run(() => useRealtimeTiptap("notes", path, { identity: { id: name, name }, local: true }))!
  return { join, socket }
}

it("syncs fields, content and presence only in the same local room, without a socket or server saves", async () => {
  const { join, socket } = localRoom()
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
})

it("keeps the people list stable on cursor moves and updates it when a person changes", () => {
  const { join } = localRoom()
  const reader = join("Reader")
  const writer = join("Writer")
  const awareness = writer.provider.value!.awareness
  const people = reader.people.value
  expect(people.map(person => person.name)).toEqual(["Reader", "Writer"])
  awareness.setLocalStateField("cursor", { anchor: 2, head: 5 })
  expect(reader.people.value).toBe(people)
  expect(reader.provider.value!.awareness.getStates().get(awareness.clientID)?.cursor).toEqual({ anchor: 2, head: 5 })

  awareness.setLocalStateField("user", { ...people[1], image: "writer.png" })
  expect(reader.people.value).toEqual([people[0], { ...people[1], image: "writer.png" }])
  awareness.setLocalStateField("user", null)
  expect(reader.people.value).toEqual([people[0]])
  awareness.setLocalStateField("user", people[1])
  expect(reader.people.value).toEqual(people)
})
