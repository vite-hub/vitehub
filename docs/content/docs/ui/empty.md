---
title: Empty
description: "Explain why a list has no results, or let the reader retry a failed request."
navigation.order: 17
navigation.group: Parts
icon: i-lucide-inbox
---

Use `Empty` when a list has no results or a request fails. Select **Retry search** to see how a successful search with no matches differs from a failure.

::example{name="EmptyExample" height=16}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="empty"}
::

### Vue package

[Install ViteHub UI](/docs/ui/installation). The Nuxt module imports `Empty` for you. In Vue with Vite, import it from `vite-hub/ui`.

```ts
import { Empty } from "vite-hub/ui";
```

## Usage

Show a loading message while the request runs. Keep any results that still work.

```vue
<Empty v-if="failed" tone="error" title="Couldn’t load files">
  <template #actions>
    <UButton @click="refresh()">Retry</UButton>
  </template>
</Empty>
<Empty v-else-if="!files.length" title="No matching files" description="Try a shorter name." />
```

## Accessibility

The title and description use a status region. An error uses an alert and shows a warning icon. The `actions` slot sits outside the announcement. Use the `icon` slot to replace the decorative icon. The default slot replaces the whole layout.

## API Reference

### Empty

#### Props

| Prop | Type | Default |
| --- | --- | --- |
| `title` | `string` | — |
| `description` | `string` | — |
| `tone` | `neutral` or `error` | `neutral` |
| `size` | `xs`, `sm` or `md` | `md` |
| `variant` | `ghost` or `outline` | `ghost` |
