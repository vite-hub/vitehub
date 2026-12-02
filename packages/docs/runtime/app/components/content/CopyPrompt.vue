<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui"

const text = useTemplateRef<HTMLElement>("text")
function markdown(node: Node): string {
  if (node instanceof HTMLElement && node.tagName === "CODE") return `\`${node.textContent ?? ""}\``
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ""
  return Array.from(node.childNodes, markdown).join("")
}
const prompt = () => text.value ? markdown(text.value).replace(/\s+/g, " ").trim() : ""
const hint = useId()
</script>

<template>
  <div class="vh-copy-prompt not-prose">
    <div ref="text" class="vh-copy-prompt-text">
      <slot />
    </div>
    <div class="vh-copy-prompt-actions">
      <CopyButton :value="prompt" label="Copy prompt" copied-label="Copied" variant="outline" size="sm" :aria-describedby="hint" />
      <span :id="hint" class="vh-copy-prompt-hint">For your coding agent.</span>
    </div>
  </div>
</template>

<style scoped>
.vh-copy-prompt {
  display: grid;
  gap: 0.75rem;
  margin-block: 1rem 1.5rem;
}

.vh-copy-prompt-text {
  padding: 0.75rem 1rem;
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
  font-size: 0.875rem;
  line-height: 1.5rem;
  color: var(--ui-text-highlighted);
  text-wrap: pretty;
  overflow-wrap: anywhere;
}

.vh-copy-prompt-text :deep(p) {
  margin: 0;
}

.vh-copy-prompt-text :deep(a) {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: var(--ui-border-accented);
  text-underline-offset: 0.2em;
}

.vh-copy-prompt-text :deep(code) {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 0.8125rem;
}

.vh-copy-prompt-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem 0.75rem;
}

.vh-copy-prompt-hint {
  font-size: 0.75rem;
  line-height: 1rem;
  color: var(--ui-text-muted);
}
</style>
