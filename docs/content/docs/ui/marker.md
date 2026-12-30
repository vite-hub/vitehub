---
title: Marker
description: "Show an inline status, a note, or a labeled separator between conversation turns."
navigation.order: 12
navigation.group: Parts
icon: i-lucide-flag
---

`Marker` is a quiet line between turns: a date separator, a branch switch, or a note that the context was compacted. Use it with [Message](/docs/ui/message). The parts match the names, props, and `data-slot` attributes of the [shadcn/ui Marker](https://ui.shadcn.com/docs/components/marker).

::example{name="MarkerExample" height=11}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="marker"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the parts. In Vue with Vite, import them from `vite-hub/ui`:

```ts
import { Marker, MarkerContent, MarkerIcon, MarkerSeparator } from "vite-hub/ui";
```

## Usage

```vue
<template>
  <Marker>
    <MarkerIcon><UIcon name="i-lucide-search" /></MarkerIcon>
    <MarkerContent>Explored 4 files</MarkerContent>
  </Marker>
</template>
```

Text and lines use your app's Nuxt UI tokens, and default styles sit in the `components` layer of `vite-hub/ui/styles.css` so utility classes override them.

## Composition

```text
Marker or MarkerSeparator
├── MarkerIcon
└── MarkerContent
```

## Variants

Use `variant` (`"ghost"` inline, or `"outline"` with a border under the row) to pick a style. `MarkerSeparator` is a centered label with a line on each side.

::example{name="MarkerVariantsExample" height=9}
::

## Status

Set `role="status"` for work in progress, so assistive technology reads the update. ViteHub does not animate status text, so write the state in it, such as "Running pnpm test".

::example{name="MarkerStatusExample" height=8}
::

## Separator

Use `MarkerSeparator` for labeled dividers, such as dates or section breaks.

::example{name="MarkerSeparatorExample" height=8}
::

## Outline

Use `outline` for status rows that keep the default alignment and separate the next row.

::example{name="MarkerBorderExample" height=8}
::

## With Icon

`MarkerIcon` shows an icon next to the content. Add `class="flex-col"` to put it above.

::example{name="MarkerIconExample" height=12}
::

## Links and Buttons

Use the `#render` slot to render the marker as a link or button. Bind `props` to your element and render `children` in it. A link gets an underline and a hover color.

::example{name="MarkerLinksExample" height=8}
::

```vue
<Marker>
  <template #render="{ props, children }">
    <a v-bind="props" href="#latest"><component :is="children" /></a>
  </template>
  <MarkerContent>Jump to the latest message</MarkerContent>
</Marker>
```

Use `NuxtLink` the same way for a route in your app.

## Accessibility

`Marker` has no role by default. Pick one from what the marker does.

### Status and Progress

For work in progress, such as "Thinking" or a running tool, pass `role="status"` to `Marker` so assistive technology reads the update. See [Status](#status).

### Labeled Separators

A separator with text, such as a date, needs no role. The lines are decorative CSS pseudo-elements, and the text reads as normal.

Do not add `role="separator"` to a labeled divider. A separator takes its name from `aria-label`, not its text, so the label is not read. Use `role="separator"` only for a divider without text.

### Decorative Icons

`MarkerIcon` sets `aria-hidden="true"`, so put the meaning in `MarkerContent`. For an icon-only marker, give `Marker` an `aria-label` (for example `<Marker aria-label="Synced">`).

### Interactive Markers

When a marker opens a page or starts an action, render an `a` or a `button` with the `#render` slot. It is then focusable with the correct role. Its text is the accessible name.

## API Reference

### Marker

Renders a `div` with `data-slot="marker"` and `data-variant`. The `#render` slot gets `props` and `children` to render another element, such as a link.

#### Props

| Prop      | Type                   | Default   | Description                      |
| --------- | ---------------------- | --------- | -------------------------------- |
| `variant` | `"ghost" \| "outline"` | `"ghost"` | Inline, or with a border under it. |

### MarkerSeparator

A centered label with a line on each side. No props. Renders a `div` with `data-slot="marker-separator"`.

### MarkerIcon

A decorative icon. No props. Renders a `span` with `data-slot="marker-icon"` and `aria-hidden="true"`.

### MarkerContent

The marker text. No props. Renders a `span` with `data-slot="marker-content"`.

## Related

See [Trace](/docs/ui/trace) and [Message](/docs/ui/message).
