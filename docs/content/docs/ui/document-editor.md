---
title: Document Editor
description: "A page that edits one Markdown document: the title, the main actions, the properties, and the editor, with a switch to the Markdown source."
navigation.order: 37
navigation.group: Collaboration
icon: i-lucide-file-pen-line
---

`DocumentEditor` is the page for one Markdown document, such as a blog post, a skill, or a note. It puts a [Document Header](/docs/ui/document-header) above your editor, such as a [Markdown Editor](/docs/ui/markdown-editor). The header holds the title, the main actions at the top right, and the properties of the document, such as its frontmatter.

::example{name="DocumentEditorExample" kit reset height=22}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="document-editor"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { DocumentEditor } from "vite-hub/ui";
```

To own the source, add the registry item instead: `npx shadcn-vue@latest add @vitehub/document-editor`.

`DocumentEditor` does not load an editor. Pages that only show the header and the source never load Tiptap.

## Usage

Put the editor in the default slot and bind the same Markdown to both. Put the main actions in `actions`, the properties people change often in `properties`, and the rest in `more`:

```vue
<script setup lang="ts">
import { ref } from "vue";
import { DocumentEditor, DocumentHeaderRow } from "vite-hub/ui";
import { MarkdownEditor } from "vite-hub/ui/markdown-editor";

const markdown = ref("We write here about what we ship.\n");
const author = ref("Ada");
const slug = ref("welcome");
</script>

<template>
  <DocumentEditor v-model="markdown" title="Welcome to the blog" source-toggle>
    <template #actions>
      <button type="button">Publish</button>
    </template>
    <template #properties>
      <DocumentHeaderRow label="Author" control="author">
        <input id="author" v-model="author">
      </DocumentHeaderRow>
    </template>
    <template #more>
      <DocumentHeaderRow label="Slug" control="slug">
        <input id="slug" v-model="slug">
      </DocumentHeaderRow>
    </template>
    <MarkdownEditor v-model="markdown" />
  </DocumentEditor>
</template>
```

The default slot takes any editor: a `MarkdownEditor` with an upload route, one bound to a Realtime room, or the editor view of your app.

The component has no width of its own. Set it with a class, such as `mx-auto max-w-3xl`. To edit the title in place, put an [Inline Edit](/docs/ui/inline-edit) in the `title` slot. The `eyebrow` slot is the line above the title, for a [Status](/docs/ui/status) or a save state.

## The Markdown source

`sourceToggle` adds a switch between your editor and the Markdown source, a plain text field bound to `v-model`. Use `v-model:mode` to read or set the side that shows, and `mode="source"` without the switch for a document that is never visual, such as a script.

When the file has more than the body, such as a YAML header, render it yourself in the `source` slot:

```vue
<DocumentEditor source-toggle>
  <MarkdownEditor v-model="body" />
  <template #source>
    <textarea v-model="file" aria-label="Markdown" />
  </template>
</DocumentEditor>
```

## Tabs and other views

The `toolbar` slot is the row between the header and the document, on the left of the switch. Use it for tabs. The `body` slot replaces the editor and the source, so the same header can sit above a version list or a settings form. It receives `{ mode }`.

## Accessibility

The title is an `h1`. The switch is a group of two radio buttons named by `modeLabel`, and arrow keys move between them. The source is a `textarea` named by `sourceLabel`. The header keeps its own keyboard support.

## API Reference

### DocumentEditor

The root. Renders a `div` with `data-slot="document-editor"` and `data-mode`.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `modelValue` | `string` | | The Markdown of the source field, bound with `v-model`. |
| `defaultValue` | `string` | | The first Markdown of the source field when there is no `v-model`. |
| `title` | `string` | | The title. The `title` slot replaces it. |
| `mode` | `"rich" \| "source"` | | The side that shows. Use with `v-model:mode`. |
| `defaultMode` | `"rich" \| "source"` | `"rich"` | The side that shows first. |
| `sourceToggle` | `boolean` | `false` | Shows the switch between the editor and the source. |
| `expanded` | `boolean` | | Whether the `more` properties show. Use with `v-model:expanded`. |
| `defaultExpanded` | `boolean` | `false` | Whether the `more` properties show at first. |
| `modeLabel` | `string` | `"Editor"` | Accessible name of the switch. |
| `richLabel` | `string` | `"Visual"` | Text of the editor option. |
| `sourceLabel` | `string` | `"Markdown"` | Text of the source option, and the name of the source field. |

#### Events

| Event | Payload | Description |
| --- | --- | --- |
| `update:modelValue` | `string` | The reader changed the source. |
| `update:mode` | `"rich" \| "source"` | The reader switched sides. |
| `update:expanded` | `boolean` | The reader opened or closed the `more` properties. |

#### Slots

| Slot | Props | Description |
| --- | --- | --- |
| `eyebrow` | | The line above the title. |
| `title` | | Replaces the title. |
| `actions` | | The main actions, at the top right. |
| `properties` | | `DocumentHeaderRow` parts that always show. |
| `more` | | `DocumentHeaderRow` parts behind the See more button. |
| `toolbar` | `{ mode }` | The row between the header and the document. |
| `default` | | The editor. |
| `source` | | Replaces the source field. |
| `body` | `{ mode }` | Replaces the editor and the source. |

## Related

See [Document Header](/docs/ui/document-header), [Markdown Editor](/docs/ui/markdown-editor), and [Workbench](/docs/ui/workbench).
