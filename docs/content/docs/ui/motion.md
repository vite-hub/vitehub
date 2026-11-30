---
title: Motion
description: "Morph a label, roll a count, swap an icon, move a list, show progress, take dropped files, and delete with Undo, with the motion helpers of @vite-hub/ui."
navigation.order: 18
navigation.group: Parts
icon: i-lucide-sparkles
---

Most motion in `@vite-hub/ui` needs no code. The motion layer moves controls by their element and role: a pointer press squashes a compact native button, a switch knob travels, a tab indicator slides, a tooltip rises, and the chevron of a `<details>` or an `aria-expanded` control turns. A sidebar that sets `data-motion-panel` follows a spring to its new width when it opens. The parts on this page are for changes that only your component knows about: a label, a count, or an icon that changes with state, a list that changes, work that runs, files that a person drags in, and a delete that can be undone. The rules behind them are in [docs/design/motion.md](https://github.com/vite-hub/vitehub/blob/main/docs/design/motion.md).

::example{name="MotionExample" height=8}
::

## Installation

Install `@vite-hub/ui` as described in [Installation](/docs/ui/installation). The Nuxt module auto-imports the parts. In Vue with Vite, import them from `vite-hub/ui`:

```ts
import { DropField, HoldToDelete, MorphText, MotionList, Progress, RollNumber, SwapIcon } from "vite-hub/ui";
```

## Usage

The label of a `UButton` already morphs when it changes. Use `MorphText` for a label outside a button:

```vue
<template>
  <MorphText :text="copied ? 'Copied' : 'Copy link'" />
</template>
```

Use `RollNumber` for a count. Only the digits that change roll, up when the count grows and down when it shrinks:

```vue
<template>
  <RollNumber :value="comments.length" />
  <RollNumber :value="cents" :text="formatPrice(cents)" />
</template>
```

Use `SwapIcon` for an icon that says what happened. `name` is the key of the swap, and the default slot draws the icon for each name. Set `exit` and `enter` with the new name: an arrow can leave the way it points, and a check or a spinner draws its stroke:

```vue
<template>
  <SwapIcon :name="saved ? 'i-lucide-check' : 'i-lucide-save'" :enter="saved ? 'draw' : undefined" v-slot="{ name }">
    <UIcon :name="name" />
  </SwapIcon>
</template>
```

Use `MotionList` in place of `<TransitionGroup>`. Render keyed items in its slot: neighbors spring to their new place, a new item grows from `origin` (the row it duplicates) or from its slot, and a removed item folds away. It renders a `<div>`. Use the `#render` slot for another element:

```vue
<template>
  <MotionList>
    <template #render="{ props, children }">
      <ul v-bind="props"><component :is="children" /></ul>
    </template>
    <li v-for="file in files" :key="file.id">{{ file.name }}</li>
  </MotionList>
</template>
```

Use `Progress` for work that runs, `DropField` for files that a person drags in, and `HoldToDelete` for a delete that can wait for Undo:

```vue
<template>
  <Progress :value="upload.progress" :done="upload.done" label="Upload cover.png" />
  <DropField accept="image/*" multiple @select="({ files }) => upload(files)" />
  <HoldToDelete :commit="() => removeFile(file.id)" @delete="hidden = true" @undo="hidden = false" />
</template>
```

`v-ring="done"` rings an element once each time `done` becomes true, for a finished action such as saved or copied. `createViteHubUI()` registers it.

Some motion comes from attributes, with no part:

- `data-motion-press` on any element makes it squash on a pointer press. `data-motion-press="icon"` squashes only its icon. `data-motion-press="none"` turns press squash off on an element or a subtree.
- `data-motion-appear="<trigger>"` on an element that appears next to its trigger, such as a bubble next to a pin, makes it come out of the trigger as a tooltip does. The value selects the trigger around the element or next to it.
- `data-motion-chevron` on an element in a `<summary>` or in a control with `aria-expanded` turns it with a spring when the control opens or closes, as the layer does with an icon there. Set its angle for each state in CSS, with no transition.
- `data-leaving="true"` on a mark that the page removes a moment later folds a copy of it away.

### Press squash

By default, only compact native buttons squash on a pointer press: a `<button>` or an `<input>` of type `button`, `submit`, or `reset`. The control must have no `role` or `role="button"`, be under 48px high, and be at most four times as wide as it is high. Links, tabs, radios, options, menu items, `<summary>`, checkboxes, wide buttons, and `[role="button"]` on other elements stay still.

At its settled pressed scale, the control shrinks by at most 6px along its longer side in untransformed layout. The spring can briefly squash farther. An icon-only control squashes its icon by 15% and keeps its background still. Space and Enter do not squash controls; a switch still grows its knob on a key press.

Use `data-motion-press` to opt another element in, `data-motion-press="icon"` to squash only its icon, or `data-motion-press="none"` to keep a button or a subtree still. An element's own `data-motion-press` beats `"none"` on an ancestor, and an opt-in does not pass down to children. `data-motion="none"` turns off all motion in a subtree.

```vue
<template>
  <a href="/deploy" style="display: inline-flex" data-motion-press>Deploy</a>
  <a href="/next" data-motion-press="icon">
    <UIcon name="i-lucide-arrow-right" />
    Next
  </a>
  <nav data-motion-press="none">
    <UButton label="Overview" />
    <UButton label="Publish" data-motion-press />
  </nav>
</template>
```

To change which controls squash across the page, pass `motion.press` to `createViteHubUI()`. `"buttons"` is the default, `"opt-in"` squashes only elements with `data-motion-press`, and `"all"` squashes every control role. An app that omits `motion.press` leaves the page's current mode unchanged. Pass `motion: false` to skip installing the motion layer.

```ts
import { createApp } from "vue";
import { createViteHubUI } from "vite-hub/ui";

const app = createApp({});
app.use(createViteHubUI({ motion: { press: "opt-in" } }));
```

## Animation

Each part continues from where it is when its value changes again in the middle of its motion. The element keeps the final text for screen readers the whole time, and holds plain text again at the end. With reduced motion turned on in the system, the parts crossfade in 150ms. Inside `data-motion="none"` they change at once.

## Without Vue

`morphText(element, text)`, `rollNumber(element, value, format?)`, `swapIcon(container, icon, { exit, enter })`, `ring(element)`, `shake(element)` for a box that refuses an action, `travel(element, { from, to })` for a thing that moves to a new place, such as a picture that opens larger, `createMotionList(container)`, `createProgress(host)`, `createDropField(field, options)`, and `createHoldToDelete(button, options)` from `vite-hub/ui/motion` do the same on any element.

## Accessibility

`MorphText` and `RollNumber` keep the final text in the element while the letters move, so a screen reader reads the new text at once and never a half state. `SwapIcon` is hidden from screen readers: give the control that holds it a label or an `aria-label`. With reduced motion turned on in the system, nothing travels and the parts crossfade in 150ms.

`installMotion(root)` from `@vite-hub/ui/motion` starts the motion layer with every effect, in a shadow root or an element that Vue does not render. A script with its own small bundle, such as a toolbar that you add to other pages, imports `installMotion` from `@vite-hub/ui/motion/core` and lists its effects, so the others stay out of the bundle: `installMotion(shadowRoot, { effects: [pressEffect, appearEffect] })`.

## API Reference

### MorphText

Renders a `span` with `data-slot="morph-text"`. Use the `#render` slot for another element: it gets `props` to bind and the text as `children`.

#### Props

| Prop   | Type     | Default  | Description                                  |
| ------ | -------- | -------- | -------------------------------------------- |
| `text` | `string` | Required | The text. A new text morphs letter by letter. |

### RollNumber

Renders a `span` with `data-slot="roll-number"` and tabular numbers. Use the `#render` slot for another element.

#### Props

| Prop     | Type                        | Default  | Description                                                        |
| -------- | --------------------------- | -------- | ------------------------------------------------------------------ |
| `value`  | `number`                    | Required | The number. The direction of the roll follows it.                  |
| `format` | `(value: number) => string` |          | Turns the number into its text, such as `n => n.toLocaleString()`. |
| `text`   | `string`                    |          | The text of `value` when the app formats it already. It wins over `format`. |

### SwapIcon

Renders a `span` with `data-slot="swap-icon"` that holds the default slot for each icon. The slot gets `{ name, spin }` and draws the icon, such as `<UIcon :name="name" />`.

#### Props

| Prop    | Type                                                        | Default  | Description                                       |
| ------- | ----------------------------------------------------------- | -------- | ------------------------------------------------- |
| `name`  | `string`                                                    | Required | The key of the icon. A new name swaps the icon.   |
| `exit`  | `"blur" \| "left" \| "right" \| "up" \| "down"`             |          | How the old icon leaves. It blurs out by default. |
| `enter` | `"blur" \| "draw" \| "left" \| "right" \| "up" \| "down"`   |          | How the new icon comes in. A spinner draws by default, other icons blur in. |
| `spin`  | `boolean`                                                   | `false`  | The icon turns, as a spinner does.                |

### MotionList

Renders a `div` with `data-slot="motion-list"` and the items of its default slot. Use the `#render` slot for a `ul` or an `ol`.

#### Props

| Prop     | Type                                                  | Default | Description                                                     |
| -------- | ----------------------------------------------------- | ------- | --------------------------------------------------------------- |
| `origin` | `(item: HTMLElement) => Element \| null \| undefined` |         | Where a new item comes from, such as the row that it duplicates. |
| `target` | `() => Element \| null \| undefined`                  |         | Where a removed item goes, such as the trash.                   |

### Progress

Renders a `div` with `role="progressbar"`, `aria-valuenow`, and `data-slot="progress"`.

#### Props

| Prop    | Type             | Default | Description                                                                 |
| ------- | ---------------- | ------- | --------------------------------------------------------------------------- |
| `value` | `number \| null` |         | A fraction from 0 to 1, or `null` while work runs with no known total. Without a value the bar is empty. |
| `done`  | `boolean`        | `false` | The work is done. A dot draws into a check.                                 |
| `label` | `string`         |         | The accessible name, such as "Upload cover.png".                            |

### DropField

Renders a `label` with `data-slot="drop-field"` around a native file input. The default slot gets `{ over }`, true while a file is over the field.

#### Props

| Prop          | Type      | Default                  | Description                                          |
| ------------- | --------- | ------------------------ | ---------------------------------------------------- |
| `accept`      | `string`  |                          | The file types of the file picker.                   |
| `multiple`    | `boolean` | `false`                  | Take more than one file.                             |
| `disabled`    | `boolean` | `false`                  | Take no files.                                       |
| `label`       | `string`  | `"Drop files to upload"` | The text of the field.                               |
| `description` | `string`  | `"or click to browse"`   | The second line, such as the size limit.             |

#### Events

| Event    | Payload             | Description                   |
| -------- | ------------------- | ----------------------------- |
| `select` | `{ files: File[] }` | Files were dropped or picked. |

### HoldToDelete

Renders a `button` with `data-slot="hold-to-delete"`. Hold it to delete. A click, such as from a screen reader, asks `confirm` first.

#### Props

| Prop        | Type                                   | Default           | Description                                                         |
| ----------- | -------------------------------------- | ----------------- | ------------------------------------------------------------------- |
| `commit`    | `() => void \| Promise<void>`          | Required          | The real delete. It runs once, after the Undo window.               |
| `item`      | `() => Element \| null \| undefined`   |                   | The item that leaves toward the trash, such as the row of the button. |
| `label`     | `string`                               | `"Hold to delete"` | An empty label shows only the trash can. Then give the button an `aria-label`. |
| `undoLabel` | `string`                               | `"Undo"`          | The label of the Undo button.                                       |
| `undoFor`   | `number`                               | `5000`            | How long Undo stays, in ms.                                         |
| `confirm`   | `() => boolean \| Promise<boolean>`    |                   | Asked before a delete that comes from a click and not a hold.       |
| `status`    | `HoldToDeleteStatus`                   |                   | The phase of the button, for `v-model:status`. The button sets it.  |

#### Events

| Event           | Payload              | Description                                           |
| --------------- | -------------------- | ----------------------------------------------------- |
| `delete`        | None                 | The hold finished. Hide the item.                     |
| `undo`          | None                 | Undo was pressed, or `commit` failed. Show the item again. |
| `error`         | `{ error: unknown }` | `commit` failed.                                      |
| `update:status` | `HoldToDeleteStatus` | The phase of the button changed: `idle`, `holding`, `leaving`, `undo`, or `committing`. |

#### Slots

| Slot   | Description                                              |
| ------ | -------------------------------------------------------- |
| `icon` | The icon in the button. The default is a trash can.        |

## Related

- [Copy Button](/docs/ui/copy-button) uses `SwapIcon`, `MorphText`, and `ring`.
