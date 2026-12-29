---
title: Editor Preview
description: "Edit Markdown beside the page it renders, in one window. Hover or focus a block on one side and the other side shows it."
navigation.order: 38
navigation.group: Chat
icon: i-lucide-columns-2
---

`EditorPreview` is an editor and its render in one: a [Markdown Editor](/docs/ui/markdown-editor) on one side and a [Browser Frame](/docs/ui/browser-frame) with your render on the other. The two are linked. Hover or focus a block in the editor and the preview outlines the element it became. Hover an element in the preview and the editor highlights its block, with an Edit button that puts the caret there. In a narrow container the preview goes below the editor.

::example{name="EditorPreviewExample" flush height=32}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="editor-preview"}
::

### Vue package

Install the Tiptap packages as [Markdown Editor](/docs/ui/markdown-editor) shows. The component has its own entry, so pages without it never load Tiptap.

```ts
import { EditorPreview } from "vite-hub/ui/editor-preview";
```

To own the source, add the item with shadcn-vue. It installs to `components/vitehub/editor-preview/`:

```bash
npx shadcn-vue@latest add @vitehub/editor-preview
```

## Usage

Bind the Markdown with `v-model`, give the component a height, and render the Markdown in the default slot. The slot receives `{ value, hoveredPath, activePath }`, and `value` changes on every keystroke.

```vue
<script setup lang="ts">
import { ref } from "vue";
import { EditorPreview } from "vite-hub/ui/editor-preview";
import Article from "./Article.vue";

const markdown = ref("# Hello\n\nWrite here.");
</script>

<template>
  <EditorPreview v-model="markdown" url="example.com/blog/hello" window-url="notes.example.com/hello" style="height: 32rem">
    <template #default="{ value }">
      <Article :markdown="value" />
    </template>
    <template #status>Saved</template>
  </EditorPreview>
</template>
```

`url` is the address of the preview. `window-url` draws one desktop window around both sides, with that address. `viewport`, `rulers`, `components`, `field`, `extensions`, `upload`, and `accept` go to the frame and the editor.

## Link the render to the source

The component cannot know which element came from which block, so the render says it. Put `data-source-path` on each element you want linked. Its value is the path of the block in the Markdown: the index of the block among the top-level blocks, counted from zero, then the index among its parent's blocks for each level below, joined with dots.

```md
# Title              <!-- 0 -->

A paragraph.         <!-- 1 -->

::card               <!-- 2 -->
First paragraph.     <!-- 2.0 -->

Second paragraph.    <!-- 2.1 -->
::
```

In a renderer that walks a tree, such as a Comark component map, the path of a node is its parent's path plus its index among the element children.

```vue
<p v-for="(block, index) in blocks" :key="index" :data-source-path="index">{{ block.text }}</p>
```

You do not have to mark every element. A block with no element of its own links to the nearest marked ancestor, so marking the top-level blocks is enough to start. When the render cannot know indexes, put a bare `data-source-text` on an element and the link matches it to the text block with the same text. `data-source-text="…"` gives that text when the element shows something else.

The linked element gets `data-source-hovered` or `data-source-active`, and the component outlines it. This works for inline content and for a same-origin `<iframe>` in the slot. A cross-origin iframe cannot be read: keep the paths yourself there, with `v-model:hovered-path` and `v-model:active-path`.

## Drive the link

`hoveredPath` and `activePath` are models. The active path is the block with the caret. The component also exposes two methods:

```vue
<script setup lang="ts">
import { useTemplateRef } from "vue";
import { EditorPreview } from "vite-hub/ui/editor-preview";

const pair = useTemplateRef("pair");
</script>

<template>
  <EditorPreview ref="pair" v-model="markdown" />
  <button type="button" @click="pair?.revealInPreview('2')">Show the third block</button>
  <button type="button" @click="pair?.focusInEditor('0')">Edit the title</button>
</template>
```

`sourceBlock()`, `sourcePathAt()`, `sourcePathOfText()`, and `sourceElement()` are the functions the link uses, for an editor or a preview of your own. `sourceLinkPlugin()` outlines a block in a Tiptap editor, `markSourceBlock(editor, path)` sets that block, and `focusSourceBlock(editor, path)` puts the caret in it.

## Replace a side

`#preview` replaces the browser frame, and `#editor` replaces the Markdown editor. `#editor` receives `{ value, update, connect }`: call `update` with the new Markdown, and call `connect` with a Tiptap editor to keep the link. Use it for a `MarkdownEditor` with parse `plugins`, with `connect` on the editor its default slot gives.

```vue
<template>
  <EditorPreview v-model="markdown">
    <template #editor="{ value, update }">
      <textarea :value="value" @input="update(($event.target as HTMLTextAreaElement).value)" />
    </template>
    <template #preview="{ value }">
      <pre>{{ value }}</pre>
    </template>
  </EditorPreview>
</template>
```

## Accessibility

Each side is a region with a label. The link works from the keyboard: the block with the caret is the active block, and its element in the preview scrolls into view with an outline. Show in preview is a button after the editor in the tab order. In the preview, a linked element that can take focus, such as one with `tabindex="0"`, is highlighted on focus, and Enter moves the caret to its block; links and buttons keep their own Enter. Edit is a button with a text label. The scroll is instant under reduced motion. On touch screens the hover link does not run, and focus does.

## API Reference

### EditorPreview

Renders a `div` with `data-slot="editor-preview"`, and `data-window` when `windowUrl` is set. The sides are `editor-preview-editor` and `editor-preview-preview`.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `modelValue` | `string` | | The Markdown, for `v-model`. |
| `defaultValue` | `string` | | The first Markdown, when there is no `v-model`. |
| `hoveredPath` | `string` | | The path of the hovered block, for `v-model:hovered-path`. |
| `defaultHoveredPath` | `string` | | The hovered block at first, when there is no `v-model:hovered-path`. |
| `activePath` | `string` | | The path of the block with the caret, for `v-model:active-path`. |
| `defaultActivePath` | `string` | | The active block at first, when there is no `v-model:active-path`. |
| `url` | `string` | | The address of the preview. |
| `windowUrl` | `string` | | Draws one window around both sides, with this address. |
| `viewport` | `"desktop" \| "mobile"` | | The size of the preview, for `v-model:viewport`. |
| `defaultViewport` | `"desktop" \| "mobile"` | `"desktop"` | The first size, when there is no `v-model:viewport`. |
| `rulers` | `boolean` | | Shows the rulers of the preview, for `v-model:rulers`. |
| `defaultRulers` | `boolean` | `false` | Shows the rulers at first, when there is no `v-model:rulers`. |
| `components` | `Record<string, ComponentInfo> \| false` | | The label and typed props of each Comark block in the editor. See [Markdown Editor](/docs/ui/markdown-editor#comark-blocks). |
| `field` | `(field) => VNode \| undefined` | | Draws the field of a typed prop of a Comark block. |
| `extensions` | `Extensions` | | Tiptap extensions of the editor. |
| `upload` | `string \| MarkdownEditorUpload` | | Where the editor uploads files. |
| `accept` | `(file: File) => boolean` | | The files the editor takes. |
| `editorLabel` | `string` | `"Editor"` | The name of the editor side. |
| `previewLabel` | `string` | `"Preview"` | The name of the preview side. |
| `editLabel` | `string` | `"Edit"` | The text of the button on a hovered element. |
| `revealLabel` | `string` | `"Show in preview"` | The name of the button beside the active block. |

#### Events

| Event | Payload | Description |
| --- | --- | --- |
| `update:modelValue` | `string` | The Markdown changed. |
| `update:hoveredPath` | `string \| undefined` | The hovered block changed. |
| `update:activePath` | `string \| undefined` | The caret moved to another block, or left the editor. |
| `update:viewport` | `"desktop" \| "mobile"` | The viewport switch changed. |
| `update:rulers` | `boolean` | The rulers button was pressed. |
| `error` | `MarkdownEditorError` | An upload failed. |

#### Slots

| Slot | Props | Description |
| --- | --- | --- |
| `default` | `{ value, hoveredPath, activePath }` | The render, inside the browser frame. |
| `preview` | `{ value, hoveredPath, activePath }` | Replaces the browser frame. |
| `editor` | `{ value, update, connect }` | Replaces the Markdown editor. |
| `status` | | A line under the editor, for a save state or a parse error. |

#### Exposed

| Method | Description |
| --- | --- |
| `revealInPreview(path)` | Scrolls the preview to the element of a block and outlines it for a moment. |
| `focusInEditor(path)` | Puts the caret in a block and scrolls the editor to it. |
