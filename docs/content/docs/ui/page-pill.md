---
title: Page Pill
description: "A floating toolbar with an optional tab for actions that belong to the active tool."
navigation.order: 19
navigation.group: Parts
icon: i-lucide-panel-bottom
---

Use `PagePill` to keep tools within reach while the page scrolls. Select **Enlarge** to change the heading size. **Design** shows or hides the second row, where you can undo, redo or reset the change.

::example{name="PagePillExample" height=14}
::

## Installation

Follow [Installation](/docs/ui/installation). The Nuxt module registers `PagePill`. In Vue, import it from `@vite-hub/ui`.

## Usage

Put the main buttons in the default slot. Use `v-if` on `#tab` to attach a second row to the bar. The app owns the active tool and its actions.

```vue
<PagePill label="Editor tools">
  <button type="button" :aria-pressed="design" @click="design = !design">Design</button>
  <template v-if="design" #tab>
    <button type="button" @click="undo">Undo</button>
    <button type="button" @click="redo">Redo</button>
    <button type="button" @click="reset">Reset</button>
  </template>
</PagePill>
```

The pill starts at the bottom center. Drag the mark to another edge or press it to collapse the bar. The browser remembers both choices for each label. Both rows use the dark colors of the Drop review toolbar in light and dark themes. Page styles do not reach the buttons inside the shadow root.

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
