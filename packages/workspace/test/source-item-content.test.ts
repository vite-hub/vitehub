import { afterEach, describe, expect, it } from "vitest"

import { custom, defineWorkspace } from "../src/index.ts"
import { resetWorkspaceRegistry, useRegisteredWorkspace } from "../src/core/registry.ts"
import { markLiveWorkspaceSource } from "../src/sources/live.ts"
import { materializeWorkspaceSources } from "../src/sources/materialization.ts"
import { readSourceItemContent, sourceItemContent } from "../src/sources/source-items.ts"
import { createWorkspaceSourceView } from "../src/sources/view.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import { registerWorkspace } from "../src/test.ts"

import type { WorkspaceSource, WorkspaceSourceItem } from "../src/core/types.ts"

type ItemBody = Omit<WorkspaceSourceItem, "key">

const bytes = new Uint8Array([0, 1, 254, 255])
const conflict = "cannot define contentStream with content or data"

async function* stream() {
  yield bytes.slice(0, 2)
  yield bytes.slice(2)
}

const valid: { expected: string | Uint8Array, item: () => ItemBody, name: string }[] = [
  { name: "text", item: () => ({ content: "text" }), expected: "text" },
  { name: "bytes", item: () => ({ content: bytes }), expected: bytes },
  { name: "empty text", item: () => ({ content: "" }), expected: "" },
  { name: "data", item: () => ({ data: { a: [1, 2] } }), expected: JSON.stringify({ a: [1, 2] }, null, 2) },
  { name: "no content", item: () => ({}), expected: "" },
  { name: "stream", item: () => ({ contentStream: stream() }), expected: bytes },
]

const invalid: { item: () => ItemBody, name: string }[] = [
  { name: "stream with content", item: () => ({ contentStream: stream(), content: "text" }) },
  { name: "stream with empty content", item: () => ({ contentStream: stream(), content: "" }) },
  { name: "stream with data", item: () => ({ contentStream: stream(), data: { a: 1 } }) },
  { name: "stream with null data", item: () => ({ contentStream: stream(), data: null }) },
]

function itemSource(item: () => ItemBody, options: { live?: boolean, startup?: boolean, sync?: boolean } = {}): WorkspaceSource {
  const source = custom({
    ...(options.startup ? { materialize: "startup" as const } : {}),
    ...(options.live ? { materialize: "lazy" as const } : {}),
    ...(options.sync ? { sync: true as const } : {}),
    async getKeys() { return ["item"] },
    async getItem(key: string) { return { key, ...item() } },
  })
  return options.live ? markLiveWorkspaceSource(source, { "docs/item": "item" }) : source
}

afterEach(() => {
  resetWorkspaceRegistry()
})

describe("Source item content", () => {
  it.each(valid)("reads $name once for every consumer", async ({ expected, item }) => {
    const binary = typeof expected === "string" ? undefined : { encoding: "binary" as const }

    const materialized = createMemoryWorkspaceStore()
    await materializeWorkspaceSources({ name: "item-content-startup", sources: { docs: itemSource(item, { startup: true }) } }, materialized)
    await expect(materialized.readFile("docs/item")).resolves.toMatchObject({ content: expected })

    registerWorkspace("item-content-sync", defineWorkspace({ store: { driver: "memory" }, sources: { docs: itemSource(item, { sync: true }) } }))
    const workspace = await useRegisteredWorkspace("item-content-sync")
    await expect(workspace.sync({ sources: ["docs"] })).resolves.toMatchObject({ status: "ready" })
    await expect(workspace.readFile("docs/item", binary)).resolves.toEqual(expected)

    const view = createWorkspaceSourceView({ name: "item-content-live", sources: { docs: itemSource(item, { live: true }) } }, createMemoryWorkspaceStore())
    await expect(view.readFile("docs/item", binary)).resolves.toEqual(expected)

    await expect(readSourceItemContent({ key: "item", ...item() })).resolves.toEqual(expected)
  })

  it.each(invalid)("rejects a $name in every consumer", async ({ item }) => {
    await expect(materializeWorkspaceSources(
      { name: "item-content-startup-error", sources: { docs: itemSource(item, { startup: true }) } },
      createMemoryWorkspaceStore(),
    )).resolves.toMatchObject({ sources: [{ status: "error", error: expect.stringContaining(conflict) }] })

    registerWorkspace("item-content-sync-error", defineWorkspace({ store: { driver: "memory" }, sources: { docs: itemSource(item, { sync: true }) } }))
    const workspace = await useRegisteredWorkspace("item-content-sync-error")
    await expect(workspace.sync({ sources: ["docs"] })).resolves.toMatchObject({ sources: [{ status: "error", error: expect.stringContaining(conflict) }] })

    const view = createWorkspaceSourceView({ name: "item-content-live-error", sources: { docs: itemSource(item, { live: true }) } }, createMemoryWorkspaceStore())
    await expect(view.readFile("docs/item")).rejects.toThrow(conflict)

    expect(() => sourceItemContent({ key: "item", ...item() })).toThrow(conflict)
  })

  it("keeps a stream as a stream until a consumer reads it", () => {
    const contentStream = stream()
    expect(sourceItemContent({ key: "item", contentStream })).toEqual({ contentStream })
    expect(sourceItemContent({ key: "item", data: [1] })).toEqual({ content: "[\n  1\n]" })
  })
})
