<script setup lang="ts">
import "../core/vitehub.css";
import "./workbench.css";
import { Columns2, Ellipsis, GripVertical, PanelLeft, PanelRight, PictureInPicture2, Plus } from "@lucide/vue";
import { Tabs, TabsPanel } from "@ui-sdk/vue/tabs";
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { Component } from "vue";
import { createWorkbench } from "./core.ts";
import type { WorkbenchEmits, WorkbenchExposed, WorkbenchProps, WorkbenchSlots } from "./types.ts";
import { WORKBENCH_MAIN_MIN_WIDTH, WORKBENCH_MIN_WIDTH } from "./layout.ts";
import WorkbenchMenu from "./WorkbenchMenu.vue";
import WorkbenchTabs from "./WorkbenchTabs.vue";

defineOptions({ name: "Workbench", inheritAttrs: false });

const props = withDefaults(defineProps<WorkbenchProps<Component>>(), {
  surfaces: () => [],
  defaultSurface: null,
  panelOpen: undefined,
  defaultPanelOpen: false,
  defaultWidth: 560,
  minWidth: WORKBENCH_MIN_WIDTH,
  mainMinWidth: WORKBENCH_MAIN_MIN_WIDTH,
  floatingToggle: false,
  floatable: false,
  panelLabel: "Right panel",
});
const emit = defineEmits<WorkbenchEmits>();
const slots = defineSlots<WorkbenchSlots<Component>>();

const root = useTemplateRef<HTMLElement>("root");
const columnsEl = useTemplateRef<HTMLElement>("columns");
const snapshot = shallowRef<unknown>(null);
const core = createWorkbench<Component>({
  id: useId(),
  input: () => ({ ...props, launcher: !!slots.launcher }),
  root: () => root.value,
  columns: () => columnsEl.value,
  changed: () => { snapshot.value = core.state; },
  settled: () => nextTick(),
  emit: { surface: id => emit("update:surface", id), panelOpen: open => emit("update:panelOpen", open) },
});
const v = computed(() => {
  void snapshot.value;
  return core.view();
});
const moveIcons: Record<"column" | "split" | "panel" | "window", Component> = { column: PanelLeft, split: Columns2, panel: PanelRight, window: PictureInPicture2 };
const menuItems = (id: string) => v.value.moves(id).map(({ kind, label }) => ({ id: kind, label, icon: moveIcons[kind] }));

watch(v, core.sync);
watch([() => props.surface, () => props.surfaces], core.syncSurface);
watch([() => props.home, () => props.surfaces], core.settle);
onMounted(core.mount);
onBeforeUnmount(core.unmount);
onUpdated(core.placeSurfaces);

const { openSurface, closeSurface, putSurface, locateSurface, togglePanel, floatSurface, dockSurface } = core;
defineExpose<WorkbenchExposed>({ openSurface, closeSurface, putSurface, locateSurface, togglePanel, floatSurface, dockSurface });
</script>

<template>
  <div
    ref="root"
    v-bind="$attrs"
    data-slot="workbench"
    :data-panel-open="v.open ? '' : undefined"
    :data-resizing="v.resizing ? '' : undefined"
    :data-moving="v.drag ? '' : undefined"
    :style="{
      '--vh-workbench-panel-width': `${v.width}px`,
      '--vh-workbench-panel-min': `${v.minWidth}px`,
      '--vh-workbench-main-min': `${v.mainMinWidth}px`,
    }"
  >
    <div data-slot="workbench-main">
      <div
        v-if="v.homed"
        ref="columns"
        data-slot="workbench-columns"
        tabindex="-1"
        :data-tabbed="v.tabbed ? '' : undefined"
        :style="{ '--vh-workbench-column-count': v.shown.length }"
      >
        <template v-if="v.tabbed">
          <Tabs v-for="(column, index) in v.shown" :key="column.tabs[0]" :value="column.active" @update:value="$event && core.activate($event)">
            <template #render="{ props: part, children }">
              <div v-bind="part" data-slot="workbench-column-header" :data-column="index" :style="{ '--vh-workbench-column': index + 1 }">
                <component :is="children" />
              </div>
            </template>
            <WorkbenchTabs
              :label="`Tabs in column ${index + 1}`"
              :tabs="v.tabItems(column.tabs)"
              :active="column.active"
              :closable="v.closable"
              :tab-id="v.tabId"
              :draggable="!v.narrow"
              @close="core.closeColumnTab"
              @drag="core.startTabDrag"
            />
            <WorkbenchMenu
              v-if="v.columnAvailable(column.tabs).length"
              data-slot="workbench-new-tab"
              data-motion="none"
              :label="`Open in column ${index + 1}`"
              :items="v.columnAvailable(column.tabs)"
              @select="putSurface($event, { kind: 'column', column: v.narrow ? undefined : index })"
            >
              <Plus aria-hidden="true" />
            </WorkbenchMenu>
            <div v-if="column.active && v.moves(column.active).length" data-slot="workbench-controls">
              <WorkbenchMenu
                data-slot="workbench-tab-menu"
                data-motion="none"
                :label="`Move ${v.surfaceById.get(column.active)!.label}`"
                :items="menuItems(column.active)"
                @select="core.move(column.active, $event)"
              >
                <Ellipsis aria-hidden="true" />
              </WorkbenchMenu>
            </div>
          </Tabs>
        </template>
        <div
          v-for="id in v.hosted"
          :key="id"
          :ref="el => core.keepBody(id, el)"
          data-slot="workbench-surface"
          :role="v.inMain(id) && v.tabbed ? 'tabpanel' : undefined"
          :aria-labelledby="v.inMain(id) && v.tabbed ? v.tabId(id) : undefined"
          :data-column="v.shownColumn(id) < 0 ? undefined : v.shownColumn(id)"
          :hidden="v.inMain(id) && v.shownColumn(id) < 0"
          :style="{ '--vh-workbench-column': v.shownColumn(id) < 0 ? undefined : v.shownColumn(id) + 1 }"
        >
          <slot :name="`surface-${id}`" :surface="v.surfaceById.get(id)!">
            <slot name="surface" :surface="v.surfaceById.get(id)!" />
          </slot>
        </div>
      </div>
      <slot />
      <button
        v-if="floatingToggle && !v.open && v.surfaces.length"
        type="button"
        data-slot="workbench-panel-toggle"
        class="workbench-floating-toggle"
        :aria-label="v.toggleTitle"
        :title="v.toggleTitle"
        aria-pressed="false"
        @click="togglePanel"
      >
        <PanelRight aria-hidden="true" />
      </button>
    </div>

    <section
      v-for="id in v.floating"
      :key="id"
      data-slot="workbench-window"
      :aria-label="v.surfaceById.get(id)!.label"
      :style="{
        '--vh-workbench-window-x': `${v.placed(id).x}px`,
        '--vh-workbench-window-y': `${v.placed(id).y}px`,
        '--vh-workbench-window-width': `${v.placed(id).width}px`,
        '--vh-workbench-window-height': `${v.placed(id).height}px`,
        '--vh-workbench-window-z': 50 + v.stack.indexOf(id),
      }"
      @pointerdown.capture="core.raise(id)"
      @pointerup="core.keepWindowSize($event, id)"
    >
      <header data-slot="workbench-window-bar" @pointerdown="core.startWindowMove($event, id)">
        <button
          type="button"
          data-slot="workbench-window-grip"
          :aria-label="`Move ${v.surfaceById.get(id)!.label}`"
          title="Drag to move, or use the arrow keys"
          @keydown="core.moveWindowWithKeys($event, id)"
        >
          <GripVertical aria-hidden="true" />
        </button>
        <component :is="v.surfaceById.get(id)!.icon" data-slot="workbench-tab-icon" aria-hidden="true" />
        <span>{{ v.surfaceById.get(id)!.label }}</span>
        <button
          type="button"
          data-slot="workbench-panel-toggle"
          :aria-label="`Dock ${v.surfaceById.get(id)!.label}`"
          :title="`Dock ${v.surfaceById.get(id)!.label}`"
          @click="dockSurface(id)"
        >
          <PanelRight aria-hidden="true" />
        </button>
      </header>
      <div :id="v.windowBodyId(id)" data-slot="workbench-window-body" :data-window-body="v.windowBody(id)" />
    </section>

    <div
      v-if="v.open"
      data-slot="workbench-resizer"
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      :aria-label="`Resize ${v.panelLabel.toLowerCase()}`"
      :aria-valuenow="v.width"
      :aria-valuemin="v.minWidth"
      @pointerdown="core.startResize"
      @keydown="core.resizeWithKeys"
      @dblclick="core.resetWidth"
    />

    <Tabs v-if="v.panelMounted" :value="v.dockedActive" @update:value="core.setActive">
      <template #render="{ props: part, children }">
        <aside v-bind="part" :inert="!v.open" data-slot="workbench-panel" :aria-label="v.panelLabel">
          <component :is="children" />
        </aside>
      </template>

      <div data-slot="workbench-panel-header" :data-empty="v.homed && !v.dockedTabs.length ? '' : undefined">
        <WorkbenchTabs :tabs="v.tabItems(v.dockedTabs)" :active="v.active" :closable="v.closable" :draggable="!v.narrow" @close="closeSurface" @drag="core.startTabDrag" />
        <button v-if="$slots.launcher" type="button" data-slot="workbench-new-tab" aria-label="Open a surface" @click="core.setActive(null)">
          <Plus aria-hidden="true" />
        </button>
        <WorkbenchMenu v-else-if="v.available.length" data-slot="workbench-new-tab" data-motion="none" label="Open tab" :items="v.available" @select="openSurface">
          <Plus aria-hidden="true" />
        </WorkbenchMenu>

        <div data-slot="workbench-controls">
          <slot name="panel-controls" />
          <WorkbenchMenu
            v-if="v.homed && v.dockedActive && v.moves(v.dockedActive).length"
            data-slot="workbench-tab-menu"
            data-motion="none"
            :label="`Move ${v.surfaceById.get(v.dockedActive)!.label}`"
            :items="menuItems(v.dockedActive)"
            @select="core.move(v.dockedActive, $event)"
          >
            <Ellipsis aria-hidden="true" />
          </WorkbenchMenu>
          <button
            v-if="floatable && !v.narrow && v.dockedActive"
            type="button"
            data-slot="workbench-panel-toggle"
            data-action="float"
            :aria-label="`Open ${v.surfaceById.get(v.dockedActive)!.label} in a window`"
            :title="`Open ${v.surfaceById.get(v.dockedActive)!.label} in a window`"
            @click="floatSurface(v.dockedActive)"
          >
            <PictureInPicture2 aria-hidden="true" />
          </button>
          <button
            type="button"
            data-slot="workbench-panel-toggle"
            :aria-label="v.toggleTitle"
            :title="v.toggleTitle"
            :aria-pressed="v.panelOpen ? 'true' : 'false'"
            @click="togglePanel"
          >
            <PanelRight aria-hidden="true" />
          </button>
        </div>
      </div>

      <TabsPanel v-for="id in v.visibleTabs" :key="id" :value="id" keep-mounted>
        <template #render="{ props: part, children }">
          <div v-bind="part" data-slot="workbench-panel-body" :data-panel-body="v.windowBody(id)">
            <component :is="children" />
            <div v-if="v.resizing" data-slot="workbench-resize-shield" />
          </div>
        </template>
        <Teleport v-if="!v.homed" :to="v.floating.includes(id) ? `#${v.windowBodyId(id)}` : 'body'" :disabled="!v.floating.includes(id)">
          <div data-slot="workbench-surface">
            <slot :name="`surface-${id}`" :surface="v.surfaceById.get(id)!">
              <slot name="surface" :surface="v.surfaceById.get(id)!" />
            </slot>
          </div>
        </Teleport>
      </TabsPanel>
      <div v-if="!v.active && $slots.launcher" data-slot="workbench-panel-body"><slot name="launcher" /></div>
    </Tabs>

    <div
      v-if="v.drag?.zone?.box"
      data-slot="workbench-drop-zone"
      :data-place="v.drag.zone.place.kind"
      :data-mark="v.drag.zone.mark === undefined ? undefined : ''"
      :style="{
        '--vh-workbench-zone-x': `${v.drag.zone.box.left}px`,
        '--vh-workbench-zone-y': `${v.drag.zone.box.top}px`,
        '--vh-workbench-zone-width': `${v.drag.zone.box.width}px`,
        '--vh-workbench-zone-height': `${v.drag.zone.box.height}px`,
        '--vh-workbench-zone-mark': `${v.drag.zone.mark}px`,
      }"
    />
    <div v-if="v.drag && !v.drag.window" data-slot="workbench-drag-ghost" :style="{ '--vh-workbench-ghost-x': `${v.drag.x}px`, '--vh-workbench-ghost-y': `${v.drag.y}px` }">
      <component :is="v.surfaceById.get(v.drag.id)!.icon" data-slot="workbench-tab-icon" aria-hidden="true" />
      {{ v.surfaceById.get(v.drag.id)!.label }}
    </div>
    <div data-slot="workbench-status" aria-live="polite">{{ v.announcement }}</div>
  </div>
</template>
