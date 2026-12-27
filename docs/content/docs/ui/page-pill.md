---
title: Page Pill
description: "A floating toolbar with an optional tab for actions that belong to the active tool."
navigation.order: 19
navigation.group: Parts
icon: i-lucide-panel-bottom
---

Use `PagePill` to keep tools within reach while the page scrolls. Select **Enlarge** to change the heading size. **Design** shows or hides the tab, where you can undo, redo or reset the change.

::example{name="PagePillExample" height=14}
::

## Installation

Follow [Installation](/docs/ui/installation). The Nuxt module registers `PagePill`. In Vue, import it from `@vite-hub/ui`.

## Usage

Put the main buttons in the default slot. Use `v-if` on `#tab` to attach a compact tab to the bar. This example uses Nuxt Icon for the SVGs. The app owns the active tool and its actions.

```vue
<PagePill label="Editor tools">
  <button type="button" :aria-pressed="design" @click="design = !design">
    <Icon name="i-lucide-pen-tool" /> Design
  </button>
  <template v-if="design" #tab>
    <button type="button" aria-label="Undo" title="Undo" @click="undo">
      <Icon name="i-lucide-undo-2" />
    </button>
    <button type="button" aria-label="Redo" title="Redo" @click="redo">
      <Icon name="i-lucide-redo-2" />
    </button>
    <button type="button" aria-label="Reset" title="Reset" @click="reset">
      <Icon name="i-lucide-rotate-ccw" />
    </button>
  </template>
</PagePill>
```

The bar floats at the bottom center. The bar and tab keep the dark surface of the Drop viewer in both themes. To place the bar in an existing dock, set `position: relative` and `inset: auto` on `PagePill`.

## Accessibility

Give each toolbar a distinct label. Use native buttons with text or an accessible name. Set `aria-pressed` on a toggle so the button shows and announces its state.

## API Reference

### PagePill

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | Required | Accessible name of the toolbar. |

#### Slots

| Slot | Content |
| --- | --- |
| `default` | Main actions. |
| `tab` | Optional actions for the active tool. |
