---
title: Workbench
description: "A page with a resizable right panel that holds tabs, such as a preview, an outline, or a review."
navigation.order: 37
navigation.group: Collaboration
icon: i-lucide-panel-right
---

`Workbench` puts a panel on the right of a page. The panel holds tabs, like a browser: people open the ones they need, close the rest, and drag the edge to resize it. When the panel opens, the page shrinks to make room.

::example{name="WorkbenchExample" kit height=24 flush}
::

## Installation

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { Workbench } from "vite-hub/ui";
```

To own the source, add the registry item instead: `npx shadcn-vue@2.9 add @vitehub/workbench`.

## Usage

Give `Workbench` a height, list the tabs in `surfaces`, and put the page in the default slot. Each tab renders in its `surface-<id>` slot:

```vue
<script setup lang="ts">
import { Eye, History } from "@lucide/vue";
import { Workbench } from "vite-hub/ui";

const surfaces = [
  { id: "preview", label: "Preview", icon: Eye, pinned: true },
  { id: "history", label: "History", icon: History, shortcut: "h" },
];
</script>

<template>
  <Workbench :surfaces="surfaces" storage-key="my-app:document-panel" class="h-dvh">
    <DocumentPage />
    <template #surface-preview><DocumentPreview /></template>
    <template #surface-history><DocumentHistory /></template>
  </Workbench>
</template>
```

A `pinned` tab is always open and has no close button. The + button lists the other surfaces, and `shortcut` is the key that opens one while that list is open. `storageKey` remembers the width, the open tabs, the selected tab, and whether the panel is open.

## Control it from your app

Use `v-model:surface` and `v-model:panel-open` when a route or a button outside the panel decides what shows. The values you pass win over the saved layout. The component instance also exposes methods:

```vue
<script setup lang="ts">
import { useTemplateRef } from "vue";

const workbench = useTemplateRef("workbench");
</script>

<template>
  <Workbench ref="workbench" :surfaces="surfaces">
    <button type="button" @click="workbench?.openSurface('history')">Show history</button>
  </Workbench>
</template>
```

## Keep a draft

Tabs stay mounted while the panel is open, so switching tabs keeps a form or a preview as it was. Set `keepMounted` to keep them when the panel closes too, for example an unsent review.

For a review page, give the surfaces the IDs `review` and `comments` and set `pinned: true` on both to keep the tabs in that order. Use `#surface-review` for the review form and `#surface-comments` for the threads.

## Windows

Set `floatable` to let people pull a tab out of the panel into a window over the main content. They drag the tab away from the tab strip, or use the window button beside the one that closes the panel. A window moves by its title bar and resizes from its corner. Its dock button, or dropping it on the right edge, puts it back in the panel.

The content moves with the tab and is not mounted again, so a draft survives. With every tab in a window, the panel closes and the main content takes the full width. Below 768 pixels the tabs stay in the panel. With `storageKey`, the windows are restored with the rest of the layout.

## A launcher instead of the menu

With a `launcher` slot, the + button opens a view inside the panel where people choose a surface, and closing the last tab with `closeSurface` returns to it. [Agent Session](/docs/ui/agent-session) uses this.

## Accessibility

The panel is an `aside` named by `panelLabel`. The tabs follow the tabs pattern, with arrow keys to move between them. The edge of the panel is a separator: Left and Right resize it, Shift makes the step larger, and a double click restores the default width. A closed panel kept by `keepMounted` is `inert`. A window is a `section` named after its surface; its move button takes the arrow keys, and Shift makes the step larger.

## API Reference

### Workbench

The root. Renders a `div` with `data-slot="workbench"`, and `data-panel-open` while the panel shows.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `surfaces` | `WorkbenchSurface[]` | `[]` | Each surface has an `id`, a `label`, an `icon` component, and optional `shortcut` and `pinned` fields. |
| `storageKey` | `string` | | Local storage key for the panel width, visibility, open tabs, selection, and windows. |
| `surface` | `string \| null` | | Controls the selection. With a launcher, `null` shows it. |
| `defaultSurface` | `string \| null` | `null` | Initial selection. Without a launcher, the first surface opens by default. |
| `panelOpen` | `boolean` | | Controls panel visibility. |
| `defaultPanelOpen` | `boolean` | `false` | Initial visibility when the app or a saved layout does not set it. |
| `defaultWidth` | `number` | `560` | Initial panel width in pixels. |
| `minWidth` | `number` | `320` | Minimum panel width in pixels. |
| `mainMinWidth` | `number` | `380` | Width in pixels to reserve for the main content during resize. |
| `keepMounted` | `boolean` | `false` | Keeps the closed panel mounted and inert. |
| `floatingToggle` | `boolean` | `false` | Shows a button over the main content to reopen the panel. |
| `floatable` | `boolean` | `false` | Lets people pull a tab out of the panel into a window they can move and resize. |
| `panelLabel` | `string` | `"Right panel"` | Accessible name of the panel. |

#### Events

| Event | Payload | Description |
| --- | --- | --- |
| `update:surface` | `string \| null` | The selection changed. |
| `update:panelOpen` | `boolean` | Panel visibility changed. |

#### Slots

| Slot | Props | Description |
| --- | --- | --- |
| `default` | | The page. |
| `surface-<id>` | `{ surface }` | The content of one tab. |
| `surface` | `{ surface }` | The content of every tab without its own slot. |
| `launcher` | | A view to choose a surface. Replaces the + menu. |
| `panel-controls` | | Actions beside the button that closes the panel. |

#### Methods

| Method | Description |
| --- | --- |
| `openSurface(id)` | Selects a tab and opens the panel. |
| `closeSurface(id)` | Closes a tab that is not pinned. With a launcher, closing the last tab returns to it. |
| `togglePanel()` | Opens or closes the panel. |
| `floatSurface(id)` | Moves a tab into a window. Needs `floatable`. |
| `dockSurface(id)` | Puts a window back in the panel and selects its tab. |

## Related

- [Agent Session](/docs/ui/agent-session) is a session page built on this panel.
- [Document Header](/docs/ui/document-header) is the top of the page beside it.
