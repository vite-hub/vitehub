---
title: Document Header
description: "The top of a document page: a title, actions, and rows of settings, with the less used rows behind a See more button."
navigation.order: 17
navigation.group: Parts
icon: i-lucide-panel-top
---

`DocumentHeader` is the header of a page that edits one document, such as a blog post or a product. It shows the title, the actions, and a list of settings. Rows in the `more` slot stay closed until the reader asks for them.

::example{name="DocumentHeaderExample" height=16}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="document-header"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the parts. In Vue with Vite, import them from `vite-hub/ui`:

```ts
import { DocumentHeader, DocumentHeaderRow } from "vite-hub/ui";
```

## Usage

Put the rows people change often in the default slot and the rest in `more`:

```vue
<template>
  <DocumentHeader title="Welcome to the blog">
    <template #actions>
      <button type="button">Publish</button>
    </template>

    <DocumentHeaderRow label="Author" control="author">
      <input id="author" value="Ada">
    </DocumentHeaderRow>

    <template #more>
      <DocumentHeaderRow label="Slug" control="slug" error="Another post uses this slug.">
        <input id="slug" value="welcome" aria-describedby="slug-error">
      </DocumentHeaderRow>
    </template>
  </DocumentHeader>
</template>
```

## Composition

```text
DocumentHeader
└── DocumentHeaderRow
```

## Features

- The `more` slot adds a "See more" button that opens and closes the extra rows.
- The open state works on its own, or you control it with `v-model:expanded`.
- A row links its label to the control, and shows an error under the value.
- A row with `missing` gets a dot beside its label, for a required value that is still empty.

## Accessibility

The button has `aria-expanded` and `aria-controls`. The closed rows are `inert`, so the keyboard and screen readers skip them. With `control`, the label is a real `label` for that control, and the error has the id `<control>-error` for `aria-describedby`.

## API Reference

### DocumentHeader

The root. Renders a `header` with `data-slot="document-header"`, and `data-expanded` while the extra rows are open. Slots: `eyebrow`, `title`, `actions`, the default slot for rows, and `more` for the rows behind the button.

#### Props

| Prop              | Type      | Default      | Description                                                  |
| ----------------- | --------- | ------------ | ------------------------------------------------------------ |
| `title`           | `string`  |              | The title. The `title` slot replaces it.                     |
| `expanded`        | `boolean` |              | Whether the extra rows are open. Use with `v-model:expanded`. |
| `defaultExpanded` | `boolean` | `false`      | Whether the extra rows start open.                           |
| `moreLabel`       | `string`  | `"See more"` | The button text while the extra rows are closed.             |
| `lessLabel`       | `string`  | `"See less"` | The button text while the extra rows are open.               |

#### Events

| Event             | Payload   | Description                             |
| ----------------- | --------- | --------------------------------------- |
| `update:expanded` | `boolean` | The reader opened or closed the extra rows. |

### DocumentHeaderRow

One setting: a label and its value. Renders a `div` with `data-slot="document-header-row"`. Slots: `icon`, `label-trailing`, and the default slot for the value.

#### Props

| Prop          | Type      | Default  | Description                                                         |
| ------------- | --------- | -------- | ------------------------------------------------------------------- |
| `label`       | `string`  | Required | The name of the setting.                                            |
| `control`     | `string`  |          | The id of the control in the row. The label points to it.           |
| `description` | `string`  |          | A longer explanation, shown as the tooltip of the label.            |
| `error`       | `string`  |          | An error shown under the value.                                     |
| `missing`     | `boolean` | `false`  | Marks a required value that is still empty.                         |
| `wide`        | `boolean` | `false`  | Lets the row take the full width.                                   |

## Related

- [Inline Edit](/docs/ui/inline-edit) edits the title or a value in place.
- [Status](/docs/ui/status) shows the state of the document.
