import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { Registry } from "../../../packages/ui/registry/registry.ts"
import contract from "../../../packages/ui/contract/api.json" with { type: "json" }

const slotOverrides = new Map([
  ["AgentSession.surface", "renderSurface"],
  ["Workbench.surface", "renderSurface"],
  ["Chat.status", "activity"],
  ["ChatSession.status", "activity"],
  ["CommentTrigger.count", "countBadge"],
  ["CommentPanel.status", "messageStatus"],
  ["CommentPanel.attachments", "replyAttachments"],
  ["CommentThread.attachments", "replyAttachments"],
])

export function portSlot(part: string, slot: string) {
  return slot === "default" ? "children" : slotOverrides.get(`${part}.${slot}`) ?? slot
}

export function uiRegistry(root: string) {
  function catalog(prefix: string) {
    const { items }: Registry = JSON.parse(readFileSync(resolve(root, `public/r/${prefix}registry.json`), "utf8"))
    const byName = new Map(items.map(item => [item.name, item]))
    function uiRange(name: string): string | undefined {
      const item = byName.get(name)
      const range = item?.dependencies?.find(dep => /^@vite-hub\/ui@>\d/.test(dep))
      if (range) return range.slice("@vite-hub/ui@".length)
      for (const dep of item?.registryDependencies ?? []) {
        const inherited = uiRange(dep.replace(/^(@vitehub|\.)\//, "").replace(/\.json$/, ""))
        if (inherited) return inherited
      }
    }
    return Object.fromEntries(items.filter(item => item.name.startsWith("example-")).map(item => [
      item.name.slice(8), { uiRange: uiRange(item.name) },
    ]))
  }
  const api = contract.components.filter(part => part.source.startsWith("registry/")).map(part => ({
    item: part.source.split("/")[1],
    name: part.name,
    props: part.props.map(prop => prop.name),
    events: part.events.map(event => event.name),
    slots: part.slots,
    portSlots: part.slots.map(slot => portSlot(part.name, slot)),
  }))
  return { vue: catalog(""), react: catalog("react/"), svelte: catalog("svelte/"), api }
}
