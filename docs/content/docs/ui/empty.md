---
title: Empty
description: Show why a list has no results, announce a failed request and give the reader a way to try again.
navigation.group: Parts
icon: i-lucide-inbox
---

Use `Empty` from `@vite-hub/ui` when a list has no results or a request fails. Show a loading message while the request runs. Keep any results that still work.

```vue
<Empty v-if="failed" tone="error" title="Couldn’t load files">
  <template #actions>
    <UButton @click="refresh()">Retry</UButton>
  </template>
</Empty>
<Empty v-else-if="!files.length" title="No matching files" description="Try a shorter name." />
```

The title and description use a status region. An error uses an alert and shows a warning icon. The `actions` slot sits outside the announcement. Use the `icon` slot to replace the decorative icon. The default slot replaces the whole layout.

## API

### Empty

#### Props

| Prop | Type | Default |
| --- | --- | --- |
| `title` | `string` | — |
| `description` | `string` | — |
| `tone` | `neutral` or `error` | `neutral` |
| `size` | `xs`, `sm` or `md` | `md` |
| `variant` | `ghost` or `outline` | `ghost` |
