---
title: Avatar Stack
description: "Show who is in a document as overlapping avatars, with a count for the rest."
navigation.order: 30
navigation.group: Collaboration
icon: i-lucide-users
---

`AvatarStack` shows the people in a document or room as overlapping avatars. It works like the stacks of [Liveblocks](https://liveblocks.io/docs/api-reference/liveblocks-react-ui#AvatarStack), [Kibo UI](https://www.kibo-ui.com/components/avatar-stack), and [Supabase UI](https://supabase.com/ui/docs/nextjs/realtime-avatar-stack): same name, a `max` that counts the "+N" item, and one avatar per person. Pass Realtime's `people` as they are.

::example{name="AvatarStackExample" height=8}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="avatar-stack"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { AvatarStack } from "vite-hub/ui";
```

## Usage

```vue
<script setup lang="ts">
import { useRealtimeTiptap } from "vite-hub/realtime/vue";

const { people } = useRealtimeTiptap("docs", "guides/welcome.md");
</script>

<template>
  <AvatarStack :people="people" variant="outline" />
</template>
```

Entries with the same `id` (such as one person in two tabs) show once, as an image or initials (`avatar-stack-image` or `avatar-stack-fallback`). Hovering an avatar shows the name, and hovering the count lists hidden names. Pass only people currently present: the stack has no away state, so someone who left or went idle drops out. Default styles sit in the `components` layer of `vite-hub/ui/styles.css`.

Pass `user: "octocat"` to load a GitHub avatar. If you also supply `image`, the stack tries that URL first. If both images fail, it shows initials.

## Outline

Use `variant="outline"` in an editor, where each person also has a caret in their color.

::example{name="AvatarStackOutlineExample" height=8}
::

## Sizes

::example{name="AvatarStackSizesExample" height=8}
::

| Size | Avatar |
| ---- | ------ |
| `sm` | 24 px  |
| `md` | 32 px  |
| `lg` | 40 px  |

## Max

`max` is the most items in the stack, counting the "+N" item, so `max` items always fit. It is at least 2, so one face always shows. `null` shows everyone.

::example{name="AvatarStackMaxExample" height=8}
::

## Accessibility

The stack has `role="group"` and an `aria-label` that names everyone, such as "3 people: Ana, Ben, Cleo". Assistive technology reads it once and skips the decorative avatars.

## API Reference

### AvatarStack

Renders a `div` with `data-slot="avatar-stack"`. Each avatar is a `span` with `data-slot="avatar-stack-item"`, and the count is a `span` with `data-slot="avatar-stack-count"`.

#### Props

| Prop      | Type                        | Default     | Description                                                           |
| --------- | --------------------------- | ----------- | --------------------------------------------------------------------- |
| `people`  | `AvatarStackPerson[]`       | Required    | `{ id, name, image?, user?, color? }`. Entries with the same `id` show once. |
| `max`     | `number \| null`            | `3`         | Most items, counting "+N". `null` shows everyone.                     |
| `size`    | `"sm" \| "md" \| "lg"`      | `"md"`      | The avatar size.                                                      |
| `variant` | `"solid" \| "outline"`      | `"solid"`   | `outline` rings each avatar in the person's `color`.                  |

## Related

See [Connection Status](/docs/ui/connection-status), [Sync Status](/docs/ui/sync-status), [Carets](/docs/ui/carets), [Realtime](/docs/realtime), and [Collaborative Editor](/docs/ui/blocks/collaborative-editor).
