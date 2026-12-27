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

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="workbench"}
::

### Vue package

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

## Columns in the main area

Set `home` to the ID of a surface to put tabs in the main area too. The main area then shows surfaces and no default slot. It starts with the home surface alone and no tab strip. When another surface opens beside it, each column gets a tab strip of its own:

::example{name="WorkbenchColumnsExample" kit height=24 flush}
::

The + button of a tab strip lists the surfaces that are not open there. The menu beside it moves the selected tab to a new column, to the panel, or to a window. A surface is in one place at a time, and its content moves without being mounted again.

### Drag a tab

People can also drag a tab from any tab strip. While they drag, the place under the pointer is highlighted:

- Another tab strip puts the tab there, at the position under the pointer. The same strip reorders it.
- The left or right side of a column opens a new column on that side.
- The panel, or the right edge of the page while the panel is closed, puts the tab in the panel and opens it.
- Anywhere else in the main area opens it in a window, with `floatable`.

A drag starts after the pointer moves 10 pixels, so a press still selects the tab. Escape cancels it. Dragging the last tab out of a column closes the column. A place the surface can't go shows no highlight and ignores the drop, such as the panel for a `mainOnly` surface. Tabs don't drag below 768 pixels.

The home surface can't close or leave while it is the only tab in the main area, and it comes back when the last other column closes. A surface with `mainOnly: true` stays out of the panel and out of windows. Closing every tab of the panel leaves its header, with the + button and the button that closes it.

`putSurface` puts a surface in a place, and `locateSurface` says where one is:

```ts fragment
workbench.value?.putSurface("changes", { kind: "split" }); // a new column on the right
workbench.value?.putSurface("changes", { kind: "column", column: 0 }); // a tab in the first column
workbench.value?.putSurface("changes", { kind: "column", column: 0, index: 0 }); // the first tab there
workbench.value?.putSurface("changes", { kind: "panel" });
workbench.value?.locateSurface("changes"); // { kind: "panel" }
```

`openSurface` selects a surface where it is. A closed surface reopens in the place it was closed from, or in the panel the first time. Below 768 pixels the columns show as one column with every tab, and they come back when the page gets wider. `storageKey` saves the columns with the rest of the layout. A layout saved before `home` was set is ignored.

## Windows

Set `floatable` to let people pull a tab out of the panel into a window over the main content. They drag the tab out of the panel and drop it over the main content, or use the window button beside the one that closes the panel. A window moves by its title bar and resizes from its corner. Its dock button puts it back in the panel, and so does dropping it on the panel. Dropping it on a tab strip makes it a tab there.

The content moves with the tab and is not mounted again, so a draft survives. With every tab in a window, the panel closes and the main content takes the full width. Below 768 pixels the tabs stay in the panel. With `storageKey`, the windows are restored with the rest of the layout.

## A launcher instead of the menu

With a `launcher` slot, the + button opens a view inside the panel where people choose a surface, and closing the last tab with `closeSurface` returns to it. [Agent Session](/docs/ui/agent-session) uses this.

## Accessibility

The panel is an `aside` named by `panelLabel`. The tabs follow the tabs pattern, with arrow keys to move between them. Each column of the main area is a tab list named after its position, and its + and move buttons are menu buttons. After a tab closes or moves, focus goes to the tab that takes its place. Dragging needs a pointer, and the move menu does the same from the keyboard. After a drop, focus goes to the moved tab and a polite live region says where it went. The edge of the panel is a separator: Left and Right resize it, Shift makes the step larger, and a double click restores the default width. A closed panel kept by `keepMounted` is `inert`. A window is a `section` named after its surface; its move button takes the arrow keys, and Shift makes the step larger.

## API Reference

### Workbench

The root. Renders a `div` with `data-slot="workbench"`, and `data-panel-open` while the panel shows.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `surfaces` | `WorkbenchSurface[]` | `[]` | Each surface has an `id`, a `label`, an `icon` component, and optional `shortcut`, `pinned`, and `mainOnly` fields. |
| `home` | `string` | | ID of the surface the main area shows by default. Turns on columns in the main area. |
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
| `default` | | The page. With `home`, it renders after the columns, for overlays. |
| `surface-<id>` | `{ surface }` | The content of one tab. |
| `surface` | `{ surface }` | The content of every tab without its own slot. |
| `launcher` | | A view to choose a surface. Replaces the + menu. |
| `panel-controls` | | Actions beside the button that closes the panel. |

#### Methods

| Method | Description |
| --- | --- |
| `openSurface(id)` | Selects a tab where it is. A closed one opens in the panel, or where it was closed from. |
| `closeSurface(id)` | Closes a tab that is not pinned. With a launcher, closing the last tab returns to it. |
| `putSurface(id, place)` | Puts a surface in a column, a new column, the panel, or a window. A column or panel place takes an `index` for the position among its tabs. Returns `false` when it can't go there. |
| `locateSurface(id)` | Returns `{ kind: "column", column }`, `{ kind: "panel" }`, `{ kind: "window" }`, or `null` when it is closed. |
| `togglePanel()` | Opens or closes the panel. |
| `floatSurface(id)` | Moves a tab into a window. Needs `floatable`. |
| `dockSurface(id)` | Puts a window back in the panel and selects its tab. |

## Related

- [Agent Session](/docs/ui/agent-session) is a session page built on this panel.
- [Document Editor](/docs/ui/document-editor) is the document page beside it.
