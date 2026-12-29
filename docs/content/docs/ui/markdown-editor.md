---
title: Markdown Editor
description: "Edit Markdown with comark-ui's editor and the ui-sdk menus. Pasted, dropped, and picked files upload to Blob with a placeholder that shows the percentage."
navigation.order: 36
navigation.group: Collaboration
icon: i-lucide-notebook-pen
---

`MarkdownEditor` edits Markdown with [comark-ui's editor](https://comark-ui.onmax.me/guide/editor/). Comark syntax stays intact on save. A document it can't save unchanged opens read-only. The ui-sdk parts supply the bubble toolbar, "/" menu, and drag handle unless the app overrides them. The text uses the [Markdown](/docs/ui/markdown) typeset, so editing looks like reading.

::example{name="MarkdownEditorExample" kit reset height=8}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="markdown-editor"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. Also install the Tiptap packages, at 3.31.4 or a later 3.x: `@tiptap/core`, `@tiptap/pm`, `@tiptap/vue-3`, `@tiptap/starter-kit`, `@tiptap/extension-image`, `@tiptap/extension-list`, `@tiptap/extension-table`, `@tiptap/extension-drag-handle`, `@tiptap/extension-drag-handle-vue-3`, and `@floating-ui/dom`. Or add the `@vitehub/markdown-editor` registry item, which adds them for you:

```sh
npx shadcn-vue@latest add @vitehub/markdown-editor
```

Import the component from its own entry. It is not in `vite-hub/ui`, so pages that only render Markdown don't load Tiptap:

```ts
import { MarkdownEditor } from "vite-hub/ui/markdown-editor";
```

## Usage

Bind the Markdown with `v-model`. Pass `upload` to accept files. A string is a route that returns `blob.handleUpload()`:

```vue
<script setup lang="ts">
import { ref } from "vue";
import { MarkdownEditor } from "vite-hub/ui/markdown-editor";

const markdown = ref("# Release notes\n");
</script>

<template>
  <MarkdownEditor v-model="markdown" upload="/api/uploads" @error="({ error, file }) => console.error(file.name, error)" />
</template>
```

```ts [server/api/uploads.post.ts]
import { defineEventHandler } from "vite-hub/server";
import { blob } from "vite-hub/blob";

// Check who may upload before this call
export default defineEventHandler(async (event) => {
  const [error, files] = await blob.handleUpload(event, {
    ensure: { maxSize: "8MB", types: ["image", "video", "audio"] },
    put: { prefix: "uploads", addRandomSuffix: true },
  });
  if (error) throw error;
  return files;
});
```

Serve the Blob store (`blob.serve`) so each file has a URL. With `upload`, the editor takes pasted and dropped images, video, and audio. The "/" menu gets an Image item that opens the file picker. Each file shows a placeholder with preview and percentage until its URL returns. The placeholder is only on your screen, so a shared room never holds a half-uploaded file.

## Comark blocks

A block such as `::trail-card{variant="outline"}` shows as an editable block, with its name and props in a header. Pass `components` to give each block a label and typed props. A string prop with `options` becomes a select. The editor reads `components` once, when it is created, and an `editor` you pass has its own, so set it there.

```vue
<script setup lang="ts">
import { ref } from "vue";
import { MarkdownEditor } from "vite-hub/ui/markdown-editor";

const markdown = ref("");
const components = {
  "trail-card": {
    label: "Trail card",
    props: {
      variant: { type: "string", options: ["outline", "solid"] },
      href: { type: "string", description: "The trail's page." },
    },
  },
} as const;
</script>

<template>
  <MarkdownEditor v-model="markdown" :components="components" />
</template>
```

To draw a field yourself, such as a media picker, pass `field`. It receives `{ component, name, prop, value, update, editable, id }` for each typed prop and returns a VNode, or `undefined` to keep the editor's own field. Call `update(value)` to write the prop, and put `id` on your control so the label points at it.

```ts
import { h } from "vue";
import type { MarkdownEditorProps } from "vite-hub/ui/markdown-editor";

const field: MarkdownEditorProps["field"] = ({ name, value, update, id }) => name === "href"
  ? h("input", { id, type: "url", value, onChange: (event: Event) => update((event.target as HTMLInputElement).value) })
  : undefined;
```

## An editor from your app

Instead of `v-model`, pass `editor` with your own Tiptap editor, such as a Realtime room's. `MarkdownEditor` adds the upload plugin and menus and leaves the content alone. The default slot receives `{ editor }` for more menus, such as mentions or emoji.

## A document page

For a page that edits one document, use [Document Editor](/docs/ui/document-editor). It puts the title, the main actions, and the frontmatter above this editor.

## Accessibility

The keyboard edits text and moves through the "/" menu. The bubble toolbar shows when text is selected. Give images useful alt text in the Markdown.

## API Reference

### MarkdownEditor

#### Props

| Prop | Description |
| --- | --- |
| `modelValue` | The Markdown, bound with `v-model`. |
| `defaultValue` | The first Markdown when there is no `v-model`. |
| `editor` | A Tiptap editor to use instead of `modelValue`. Read once, at mount. |
| `upload` | A Blob upload route, or `(file, progress) => Promise<url>` for other storage. `progress` takes 0 to 1. |
| `accept` | Files to take. Images, video, and audio by default. |
| `plugins` | The parse plugins the page renders with, so a document that needs them opens read-only. |
| `components` | What each Comark block shows in its header: a label and its props as typed fields. `false` draws blocks as bare elements. Read once, and not used with `editor`. |
| `field` | `(field) => VNode \| undefined`. Draws the field of a typed prop. Return `undefined` to keep the editor's own field. Read once, and not used with `editor`. |
| `extensions` | More Tiptap extensions for the editor bound to `modelValue`. |

`error` fires with `{ error, file }` when an upload fails. Its placeholder is gone by then. A string `upload` uses `blobUpload(route)`.
