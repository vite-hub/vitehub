---
title: Sync Status
description: "Show whether edits are loading, saving, saved, or not saved, with a custom label and an accessible live status."
navigation.order: 32
navigation.group: Collaboration
icon: i-lucide-cloud-check
---

`SyncStatus` shows if local edits are saved. The values follow [Liveblocks' Yjs sync status](https://liveblocks.io/docs/api-reference/liveblocks-yjs) (`loading`, `synchronizing`, `synchronized`), plus `error` for a failed save. The parts match [Kibo UI's Status](https://www.kibo-ui.com/components/status).

::example{name="SyncStatusExample" height=8}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="sync-status"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the parts. In Vue with Vite, import them from `vite-hub/ui`:

```ts
import { SyncStatus, SyncStatusIndicator, SyncStatusLabel } from "vite-hub/ui";
```

## Usage

Derive `status` from a Realtime room (see [Collaborative Editor](/docs/ui/blocks/collaborative-editor#connect-realtime) for the full `history.checkpoint()` save handler):

```vue
<script setup lang="ts">
import { computed, ref } from "vue";
import type { SyncStatusValue } from "vite-hub/ui";
import { useRealtimeTiptap } from "vite-hub/realtime/vue";

const realtime = useRealtimeTiptap("docs", "guides/welcome.md");
const failed = ref(false);
const sync = computed<SyncStatusValue>(() => {
  if (!realtime.synced.value) return "loading";
  if (realtime.history.pending.value) return "synchronizing";
  return failed.value ? "error" : "synchronized";
});
</script>

<template>
  <SyncStatus :status="sync" />
</template>
```

Without children, `SyncStatus` renders `SyncStatusIndicator` and `SyncStatusLabel` with default labels `"Loading"`, `"Saving"`, `"Saved"`, and `"Not saved"`. Pending states pulse except under reduced motion, and every part sets `data-status`. Pair it with [Connection Status](/docs/ui/connection-status), since an offline editor can still have unsaved edits.

## Custom Label

Put details such as the save time in `SyncStatusLabel`. Its default slot receives `{ status }`.

::example{name="SyncStatusLabelExample" height=8}
::

## Accessibility

`SyncStatus` has `role="status"`, so screen readers announce "Saved" or "Not saved" without moving focus. The indicator is decorative and only the error state changes text color, so the label carries the meaning.

## API Reference

### SyncStatus

The root. Renders a `div` with `data-slot="sync-status"` and `data-status`.

#### Props

| Prop     | Type                                                           | Default  | Description               |
| -------- | -------------------------------------------------------------- | -------- | ------------------------- |
| `status` | `"loading" \| "synchronizing" \| "synchronized" \| "error"`    | Required | Where local edits stand.  |

### SyncStatusIndicator

A dot that shows the status. No props. Renders a `span` with `data-slot="sync-status-indicator"`.

### SyncStatusLabel

The status as text. The default slot receives `{ status }`. No props. Renders a `span` with `data-slot="sync-status-label"`.

## Related

See [Connection Status](/docs/ui/connection-status), [Avatar Stack](/docs/ui/avatar-stack), and [Collaborative Editor](/docs/ui/blocks/collaborative-editor).
