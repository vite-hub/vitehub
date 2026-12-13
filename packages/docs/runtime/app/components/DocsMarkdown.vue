<script setup lang="ts">
import { MarkdownDocument } from "@comark/vue/components/MarkdownDocument"
import { useViteHubUIMotionEnabled } from "@vite-hub/ui"
import { components as lazyBlocks } from "comark-ui/vue/lazy"
import { camelize, capitalize, defineAsyncComponent } from "vue"
import customComponents from "#docs/custom-components"
import contentComponents from "#docs/components"

import type { Component } from "vue"
import type { ElementNode, Node as ComarkNode } from "comark"
import type { DocsDocument } from "@vite-hub/docs"

const props = defineProps<{
  document: DocsDocument
  components?: Record<string, Component>
}>()

const blocks: Record<string, Component> = lazyBlocks
const motionEnabled = useViteHubUIMotionEnabled()

const callout = (type: string, title?: string): Component => defineComponent({
  name: `${type[0]!.toUpperCase()}${type.slice(1)}Callout`,
  setup: (_, { slots }) => () => h(blocks.GithubCallout!, { type, title }, slots),
})
const callouts = {
  Note: callout("note", "Note"),
  Tip: callout("tip", "Tip"),
  Important: callout("important", "Important"),
  Warning: callout("warning", "Warning"),
  Caution: callout("caution", "Caution"),
  Callout: callout("note"),
} satisfies Record<string, Component>

const contentBlocks = Object.fromEntries(Object.entries(contentComponents).flatMap(([tag, load]) => load ? [[tag, defineAsyncComponent(async () => (await load()).default)]] : []))
const componentKey = (tag: string) => capitalize(camelize(tag))
const byKey = (maps: Record<string, Component>[]) => Object.fromEntries(maps.flatMap(map => Object.entries(map).map(([tag, component]) => [componentKey(tag), component])))
const comarkBlocks = byKey([blocks, callouts])
const overrides = computed(() => byKey([contentBlocks, customComponents, props.components ?? {}]))
const resolved = computed(() => ({
  ...comarkBlocks,
  ...overrides.value,
  ...(motionEnabled ? {} : { ProseMotionRuntime: () => null }),
}))

const unbrokenCodeLength = 24
const isShortText = (children: ComarkNode[]) => children.length === 1 && typeof children[0] === "string" && children[0].length <= unbrokenCodeLength

function renderNodes(nodes: ComarkNode[], inPre = false): ComarkNode[] {
  return nodes.map((node): ComarkNode => {
    if (typeof node === "string" || node[0] === null) return node
    const [tag, attributes, ...children] = node
    const { block, blockProps } = attributes
    if (tag === "comark-html" && typeof block === "string" && overrides.value[componentKey(block)]) {
      return [block, (blockProps ?? {}) as ElementNode[1], ...renderNodes(children, inPre)]
    }
    if (tag === "code" && !inPre && isShortText(children)) return [tag, { ...attributes, "data-nowrap": "" }, ...children]
    return [tag, attributes, ...renderNodes(children, inPre || tag === "pre")]
  })
}
const nodes = computed(() => renderNodes(props.document.nodes))
useDocsComarkCss(nodes, overrides, comarkBlocks)
</script>

<template>
  <MarkdownDocument
    :value="{ nodes, frontmatter: {}, meta: {} }"
    :components="resolved"
  />
</template>
