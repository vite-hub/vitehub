---
title: Bubble
description: "Frame message text in one of five Bubble variants and a tone, align it to a side, group Bubbles, and attach reactions."
navigation.order: 11
navigation.group: Parts
icon: i-lucide-message-circle
---

`Bubble` frames the text of a turn. Five variants and a tone cover the current user, the assistant, quiet notes, and errors. The parts match the names and `data-slot` attributes of the [shadcn/ui Bubble](https://ui.shadcn.com/docs/components/bubble). Colors come from your app's Nuxt UI tokens.

`Bubble` is only the frame (fitting its content up to 80% of the container width, with default styles in the `components` layer of `vite-hub/ui/styles.css` so utility classes such as `class="max-w-lg"` override them). Put avatars, names, timestamps, and message actions in [Message](/docs/ui/message).

::example{name="BubbleExample" height=26}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="bubble"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the parts. In Vue with Vite, import them from `vite-hub/ui`:

```ts
import { Bubble, BubbleContent, BubbleGroup, BubbleReactions } from "vite-hub/ui";
```

## Usage

```vue
<template>
  <Bubble>
    <BubbleContent>I checked the build output and removed the stale route.</BubbleContent>
    <BubbleReactions role="img" aria-label="Reaction: thumbs up">
      <span>👍</span>
    </BubbleReactions>
  </Bubble>
</template>
```

## Composition

```text
BubbleGroup
└── Bubble
    ├── BubbleContent
    └── BubbleReactions
```

## Variants

Use `variant` to change the look.

::example{name="BubbleVariantsExample" height=48}
::

| Variant       | Use for                                       |
| ------------- | --------------------------------------------- |
| `solid`       | The current user. Uses the primary color.     |
| `soft`        | Normal conversation content and quiet notes. With a `tone` other than `neutral`, a subtle tint of that color. |
| `outline`     | Secondary or rich content, with a border. |
| `ghost`       | Unframed assistant text or rich content.      |
| `destructive` | Errors and failed actions.                    |

`ghost` removes the maximum width, so assistant text and rich content can use the full row.

## Alignment

Set `align` on `Bubble` to `"start"` or `"end"`. In a chat, set `align` on [Message](/docs/ui/message) instead; a bubble in a `Message` with `align="end"` aligns to the end.

::example{name="BubbleAlignmentExample" height=10}
::

## Bubble Group

Group consecutive bubbles from one sender. Set `align` on each `Bubble`, not on the group.

::example{name="BubbleGroupExample" height=22}
::

## Links and Buttons

Use the `render` slot of `BubbleContent` to render another element or component, with hover and focus styles. Bind `props` to your element: they hold `data-slot="bubble-content"`.

::example{name="BubbleLinksExample" height=14}
::

```vue
<BubbleContent>
  <template #render="{ props }">
    <NuxtLink v-bind="props" to="/runs/42">Open run 42</NuxtLink>
  </template>
</BubbleContent>
<BubbleContent>
  <template #render="{ props }">
    <button v-bind="props" type="button" @click="retry">Retry the deploy</button>
  </template>
</BubbleContent>
```

## Reactions

Use `BubbleReactions` for reactions or quick actions. Place the row with `side` and `align`. `side="top"` puts it on the upper edge. Reactions overlap the bubble edge, so leave vertical space between rows, as the larger `gap` in the examples does.

::example{name="BubbleReactionsExample" height=25}
::

## Show More

Put a toggle in `BubbleContent` to show more or less of a long message. The button sets `aria-expanded` and `aria-controls`.

::example{name="BubbleCollapsibleExample" height=20}
::

## Tooltip

Put a `UTooltip` in `BubbleReactions` to show details on hover, such as when the message was read.

::example{name="BubbleTooltipExample" height=9}
::

## Popover

Put a `UPopover` in `BubbleReactions` to show more on demand, such as the full error of a failed action.

::example{name="BubblePopoverExample" height=9}
::

## Accessibility

`Bubble` is only the visual surface. Keep conversation semantics on the container, such as `role="log"` as [Chat](/docs/ui/chat) does.

### Labeling Reactions

A screen reader reads each emoji with no context, and `+8` as "plus eight". Give a read-only row `role="img"` and an `aria-label` (as in [Usage](#usage)) so it is read once and hides each emoji from assistive technology.

For interactive reactions, use buttons. Give icon-only buttons an `aria-label`:

```vue
<BubbleReactions>
  <UButton color="neutral" variant="ghost" size="xs" square icon="i-lucide-thumbs-up" aria-label="Thumbs up" />
</BubbleReactions>
```

### Interactive Bubbles

For a clickable bubble, render a `button` or an `a` in the `render` slot of `BubbleContent` (see [Links and Buttons](#links-and-buttons)). It is then focusable, has the correct role, shows a focus ring, and uses its text as the accessible name.

### Meaning Beyond Color

Variants show role and tone with color. Do not use color alone. In a `destructive` bubble, say "Failed" in the text.

## API Reference

### Bubble

Renders a `div` with `data-slot="bubble"`, `data-variant`, `data-tone`, and `data-align`.

#### Props

| Prop      | Type                                                                   | Default     | Description |
| --------- | ---------------------------------------------------------------------- | ----------- | ----------- |
| `variant` | `"solid" \| "soft" \| "outline" \| "ghost" \| "destructive"`          | `"solid"`   | The look of the bubble. |
| `tone`    | `"neutral" \| "success" \| "warning" \| "error" \| "info"`            | `"neutral"` | The tint of a `soft` bubble. |
| `align`   | `"start" \| "end"`                                                     | `"start"`   | Inline alignment. |

### BubbleContent

The framed content. Renders a `div` with `data-slot="bubble-content"`.

#### Slots

| Slot      | Scope                  | Description |
| --------- | ---------------------- | ----------- |
| `default` |                        | The content. |
| `render`  | `{ props, children }`  | Renders your own element, such as a link. Bind `props` to it. |

### BubbleReactions

A reaction row that overlaps the bubble edge. Renders a `div` with `data-slot="bubble-reactions"`.

#### Props

| Prop    | Type                | Default    | Description                                      |
| ------- | ------------------- | ---------- | ------------------------------------------------ |
| `side`  | `"top" \| "bottom"` | `"bottom"` | The bubble edge for the reactions. |
| `align` | `"start" \| "end"`  | `"end"`    | Inline alignment of the reactions. |

### BubbleGroup

Groups consecutive bubbles from one sender. No props. Renders a `div` with `data-slot="bubble-group"`.

## Related

See [Message](/docs/ui/message) (aligning bubbles in a turn) and [Marker](/docs/ui/marker).
