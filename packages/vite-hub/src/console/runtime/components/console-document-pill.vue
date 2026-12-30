<script setup lang="ts">
import { ref } from "vue";
import type { WorkbenchSurface } from "@vite-hub/ui";
import Icon from "./console-icon.vue";
import ConsoleMark from "./console-mark.vue";
import ConsoleMenu from "./console-menu.vue";
import type { ConsoleMenuItem } from "./console-overlay";
import ConsoleTooltip from "./console-tooltip.vue";

defineProps<{
  activeSurface?: string | null;
  canEditMode?: boolean;
  canSource?: boolean;
  editingItems?: ConsoleMenuItem[][];
  surfaces: WorkbenchSurface[];
  local?: boolean;
  menuItems?: ConsoleMenuItem[][];
  mode: "rich" | "source";
  panelOpen?: boolean;
  pending?: boolean;
  showMore?: boolean;
}>();

const emit = defineEmits<{
  openSurface: [id: string];
  toggleMode: [];
}>();

const collapsed = ref(false);
</script>

<template>
  <div class="vh-doc-pill-dock">
    <div
      class="vh-doc-pill"
      data-touch-exact
      :data-collapsed="collapsed ? '' : undefined"
      role="toolbar"
      aria-label="Document controls"
    >
      <ConsoleTooltip :text="collapsed ? 'Expand ViteHub controls' : 'Collapse controls'">
        <button
          type="button"
          class="vh-doc-pill__btn vh-doc-pill__mark"
          :aria-expanded="!collapsed"
          :aria-label="collapsed ? 'Expand document controls' : 'Collapse document controls'"
          @click="collapsed = !collapsed"
        >
          <ConsoleMark class="vh-doc-pill__hex" />
          <span v-if="collapsed && pending" class="vh-doc-pill__dot" aria-hidden="true" />
        </button>
      </ConsoleTooltip>

      <template v-if="!collapsed">
        <template v-if="canSource">
          <span class="vh-doc-pill__sep" aria-hidden="true" />
          <ConsoleTooltip
            :text="mode === 'source' ? 'Back to rich editor' : 'View Markdown source'"
            :kbds="['meta', '/']"
          >
            <button
              type="button"
              class="vh-doc-pill__btn vh-doc-pill__btn--text"
              :aria-label="mode === 'source' ? 'Rich' : 'Source'"
              :data-active="mode === 'source' ? '' : undefined"
              :aria-pressed="mode === 'source'"
              @click="emit('toggleMode')"
            >
              <Icon :name="mode === 'source' ? 'i-lucide-file-text' : 'i-lucide-code'" class="size-3.5" aria-hidden="true" />
              <span>{{ mode === 'source' ? 'Rich' : 'Source' }}</span>
            </button>
          </ConsoleTooltip>
        </template>

        <template v-if="surfaces.length">
          <span class="vh-doc-pill__sep" aria-hidden="true" />
          <ConsoleTooltip v-for="item in surfaces" :key="item.id" :text="item.label">
            <button
              type="button"
              class="vh-doc-pill__btn"
              :data-active="panelOpen && activeSurface === item.id ? '' : undefined"
              :aria-pressed="panelOpen && activeSurface === item.id"
              :aria-label="item.label"
              @click="emit('openSurface', item.id)"
            >
              <component :is="item.icon" class="size-3.5" aria-hidden="true" />
            </button>
          </ConsoleTooltip>
        </template>

        <template v-if="(canEditMode && editingItems?.length) || (showMore && menuItems?.length)">
          <span class="vh-doc-pill__sep" aria-hidden="true" />
          <ConsoleMenu
            v-if="canEditMode && editingItems?.length"
            :items="editingItems"
            :content="{ side: 'top', align: 'center', sideOffset: 8 }"
            :ui="{ content: 'w-72', itemDescription: 'whitespace-normal!' }"
          >
            <button
              type="button"
              class="vh-doc-pill__btn vh-doc-pill__btn--text"
              :data-tone="local ? 'warning' : undefined"
              :aria-label="`Editing: ${local ? 'Local only' : 'Collaborative'}`"
            >
              <Icon :name="local ? 'i-lucide-laptop' : 'i-lucide-users'" class="size-3.5" aria-hidden="true" />
              <span class="hidden sm:inline">{{ local ? "Local" : "Shared" }}</span>
            </button>
          </ConsoleMenu>
          <ConsoleMenu
            v-if="showMore && menuItems?.length"
            :items="menuItems"
            :content="{ side: 'top', align: 'end', sideOffset: 8 }"
          >
            <button type="button" class="vh-doc-pill__btn" aria-label="More actions">
              <Icon name="i-lucide-ellipsis" class="size-3.5" aria-hidden="true" />
            </button>
          </ConsoleMenu>
        </template>
      </template>
    </div>
  </div>
</template>

<style>
.vh-doc-pill-dock {
  bottom: max(1rem, env(safe-area-inset-bottom, 0px));
  container-type: inline-size;
  display: flex;
  justify-content: center;
  margin-top: auto;
  padding-inline: 0.5rem;
  pointer-events: none;
  position: sticky;
  z-index: 20;
}

.vh-doc-pill {
  align-items: center;
  backdrop-filter: blur(12px);
  background: color-mix(in oklab, var(--ui-bg-inverted) 92%, transparent);
  border: 1px solid var(--vh-doc-pill-line);
  border-radius: 0.75rem;
  box-shadow: var(--vh-shadow-floating);
  color: var(--vh-doc-pill-text);
  display: inline-flex;
  gap: 0.125rem;
  max-width: 100%;
  padding: 0.25rem;
  pointer-events: auto;
  --vh-doc-pill-line: color-mix(in oklab, var(--ui-text-inverted) 12%, transparent);
  --vh-doc-pill-text: color-mix(in oklab, var(--ui-text-inverted) 82%, transparent);
}

.vh-doc-pill__sep {
  background: var(--vh-doc-pill-line);
  flex: none;
  height: 1rem;
  margin-inline: 0.125rem;
  width: 1px;
}

.vh-doc-pill__btn {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: 0.5rem;
  color: inherit;
  cursor: pointer;
  display: inline-flex;
  flex: none;
  font-size: 0.75rem;
  font-weight: 500;
  gap: 0.375rem;
  height: 1.75rem;
  justify-content: center;
  min-width: 1.75rem;
  padding: 0 0.375rem;
  position: relative;
  transition: background-color 140ms ease-out, color 140ms ease-out;
  user-select: none;
  white-space: nowrap;
}

.vh-doc-pill__btn--text {
  padding-inline: 0.5rem;
}

.vh-doc-pill__btn:hover {
  background: var(--vh-doc-pill-line);
  color: var(--ui-text-inverted);
}

.vh-doc-pill__btn[data-active] {
  background: var(--ui-text-inverted);
  color: var(--ui-bg-inverted);
}

.vh-doc-pill__btn[data-tone="warning"] {
  color: var(--ui-warning);
}

.vh-doc-pill__mark {
  color: var(--ui-text-inverted);
}

.vh-doc-pill__hex {
  height: 0.9375rem;
  width: 1rem;
}

.vh-doc-pill__dot {
  background: var(--ui-warning);
  border-radius: 9999px;
  box-shadow: 0 0 0 2px var(--ui-bg-inverted);
  height: 0.4375rem;
  inset-block-start: 0.1875rem;
  inset-inline-end: 0.1875rem;
  position: absolute;
  width: 0.4375rem;
}

@media (pointer: coarse) {
  .vh-doc-pill__btn {
    height: 2.75rem;
    min-width: 2.75rem;
  }
}

@container (max-width: 30rem) {
  .vh-doc-pill__sep,
  .vh-doc-pill__btn--text > span {
    display: none;
  }

  .vh-doc-pill__btn {
    flex-shrink: 1;
    min-width: 0;
    padding-inline: 0;
    width: 2.75rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .vh-doc-pill__btn {
    transition: none;
  }
}
</style>
