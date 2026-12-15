---
title: Inline Edit
description: "Text that a click edits in place, with no edit mode. It saves on Enter, on blur, or while you type, and Escape puts the old text back."
navigation.order: 16
navigation.group: Parts
icon: i-lucide-text-cursor-input
---

`InlineEdit` shows a value as the text around it. A click puts the caret in the text, and the person types. There is no Edit button and no edit mode. Enter or a click outside saves; Escape puts the saved text back. Use it for titles, names, labels, and short descriptions that a person changes often.

::example{name="InlineEditExample" height=12}
::

## Installation

Install `@vite-hub/ui` as described in [Installation](/docs/ui/installation). The Nuxt module auto-imports `InlineEdit`. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { InlineEdit, useInlineEdit } from "vite-hub/ui";
```

## Usage

Bind the value with `v-model`. The field takes the font, size, and color of its parent, so put it where the text was:

```vue
<template>
  <h1><InlineEdit v-model="page.title" label="Page title" required /></h1>
</template>
```

`v-model` changes only after a save. The field holds the draft until then.

### Save to the server

Pass `save`. While it runs, the field shows a spinner and sets `aria-busy`. When it throws, the field keeps the draft, shows the error message, and offers Retry. `v-model` changes only after `save` resolves:

```vue
<script setup lang="ts">
async function rename(title: string) {
  await $fetch(`/api/pages/${page.id}`, { method: "PATCH", body: { title } });
}
</script>

<template>
  <InlineEdit v-model="page.title" :save="rename" label="Page title" />
</template>
```

A second save waits for the first, then saves the last draft. A value that arrives from outside, such as from another tab, replaces the text unless the person has unsaved edits.

### Validate

`validate` returns a message, or nothing when the value is good. The field keeps the focus, shakes, and shows the message until the text is good again:

```vue
<template>
  <InlineEdit v-model="slug" :validate="value => !/^[a-z0-9-]+$/.test(value) && 'Use lowercase words joined by dashes'" />
</template>
```

`required` puts the saved value back when the field is empty. The field trims spaces before it saves; set `keep-spaces` to keep them.

### Several lines

`multiline` renders a text area that grows with its text. Enter adds a line, and Ctrl or Cmd with Enter saves. With `submit-on-enter`, Enter saves and Shift with Enter adds a line, as in a chat box:

```vue
<template>
  <InlineEdit v-model="description" multiline placeholder="Add a description" />
</template>
```

### Save while typing

`autosave` saves after a pause in typing: `true` waits 500 ms, or pass a number of ms. The field also saves on blur. Both wait for IME composition to finish.

On unmount, a field with unsaved, finalized text attempts a save. Without a `save` callback, it updates `v-model` before removal. An async `save` can finish after removal, but the field won't emit model updates, `save`, or `error` after unmount. If you need those events, wait for the exposed `commit()` before removing the field.

```vue
<template>
  <InlineEdit v-model="note" multiline autosave :save="saveNote" />
</template>
```

### Show the status yourself

The `status` slot replaces the spinner and the error. It gets `status`, `error`, and `retry`. Use it to show the status in another place, such as with [Sync Status](/docs/ui/sync-status):

```vue
<template>
  <InlineEdit v-model="title" :save="rename">
    <template #status="{ status }">
      <span v-if="status === 'saved'">Saved</span>
    </template>
  </InlineEdit>
</template>
```

## Without the component

`useInlineEdit()` has the same save rules with no markup. Use it for an editor that is not a text field, such as a [Markdown Editor](/docs/ui/markdown-editor):

```vue
<script setup lang="ts">
import { MarkdownEditor } from "vite-hub/ui/markdown-editor";
import { useInlineEdit } from "vite-hub/ui";

const body = useInlineEdit({ value: () => doc.body, save: saveBody, autosave: true, trim: false });
</script>

<template>
  <MarkdownEditor v-model="body.draft.value" />
  <p v-if="body.error.value">{{ body.error.value }}</p>
</template>
```

Call `body.commit()` before the page leaves, so a draft from the last pause is saved. `useInlineEdit` is also in `vite-hub/ui/headless`.

## Features

- Always a real `input` or `textarea`: native undo, spell check, IME, autofill, and mobile keyboards work.
- No edit mode: a hover shows that the text is editable, and the focus shows a field.
- Enter, blur, or a pause saves. Escape cancels an unsaved draft, but cannot undo a write already in progress. Saves don't start while an IME composes text.
- One save at a time, and the last draft wins.
- A failed save keeps the draft and offers Retry.
- `data-status` on the root is `idle`, `saving`, `saved`, `invalid`, or `error`, for your own styles.

## Accessibility

Name the field with `label`, because it has no visible label. An error sets `aria-invalid` and points `aria-describedby` at the message, and the message has `role="alert"`. A save announces `savedLabel` in a polite live region. `class` and other attributes go to the root.

## API Reference

### InlineEdit

#### Props

| Prop            | Type                                                   | Default          | Description |
| --------------- | ------------------------------------------------------ | ---------------- | ----------- |
| `modelValue`    | `string`                                               |                  | The saved value. Changes only after a save. |
| `defaultValue`  | `string`                                               | `""`             | The first value without `v-model`. |
| `label`         | `string`                                               |                  | The accessible name of the field. |
| `save`          | `(value: string) => unknown`                           |                  | Stores the value. Throw or reject to keep the draft and show the error. |
| `validate`      | `(value: string) => string \| false \| null \| undefined` |               | Returns a message when the value can't be saved. |
| `multiline`     | `boolean`                                              | `false`          | A text area that grows with its text. |
| `submitOnEnter` | `boolean`                                              | `false`          | In a multiline field, Enter saves and Shift with Enter adds a line. |
| `autosave`      | `boolean \| number`                                    | `false`          | Save after this many ms without a key. `true` is 500 ms. |
| `keepSpaces`    | `boolean`                                              | `false`          | Keep spaces at the start and end. Without it, the field trims them before the save. |
| `required`      | `boolean`                                              | `false`          | Put the saved value back when the field is empty. |
| `selectOnFocus` | `boolean`                                              | `false`          | Select all the text when the field gets focus. |
| `placeholder`   | `string`                                               |                  | The text of an empty field. |
| `maxlength`     | `number`                                               |                  | The most characters the field takes. |
| `disabled`      | `boolean`                                              | `false`          | The field can't get focus. |
| `readonly`      | `boolean`                                              | `false`          | The field can get focus and be copied, but not changed. |
| `savingLabel`   | `string`                                               | `"Saving…"`      | The name of the spinner. |
| `savedLabel`    | `string`                                               | `"Saved"`        | The announcement after a save. |
| `errorLabel`    | `string`                                               | `"Couldn't save"` | The error when `save` fails without a message. |
| `retryLabel`    | `string`                                               | `"Retry"`        | The label of the Retry button. |

#### Events

| Event    | Payload            | Description |
| -------- | ------------------ | ----------- |
| `save`   | `{ value: string }`  | The value is saved. `update:modelValue` comes first. |
| `cancel` | None                 | Escape put the saved value back. |
| `error`  | `{ error: unknown }` | `save` threw or rejected. |

#### Exposed

| Name     | Type                     | Description |
| -------- | ------------------------ | ----------- |
| `focus`  | `() => void`             | Puts the caret in the field. |
| `commit` | `() => Promise<boolean>` | Validates and saves the draft now. |
| `cancel` | `() => void`             | Puts the saved value back. |

### useInlineEdit

`useInlineEdit(options): { draft, value, status, error, dirty, commit, cancel }`

| Option       | Type                                          | Description |
| ------------ | --------------------------------------------- | ----------- |
| `value`      | `MaybeRefOrGetter<string>`                    | The saved value. |
| `save`       | `(value: string) => unknown`                  | Stores the value. |
| `validate`   | `(value: string) => string \| false \| null \| undefined` | Returns a message when the value can't be saved. |
| `autosave`   | `MaybeRefOrGetter<boolean \| number>`         | Save after a pause in typing. |
| `trim`       | `MaybeRefOrGetter<boolean>`                   | Default `true`: remove spaces at the start and end before the save. |
| `required`   | `MaybeRefOrGetter<boolean>`                   | Put the saved value back when the draft is empty. |
| `errorLabel` | `MaybeRefOrGetter<string>`                    | The error when `save` fails without a message. |
| `onSaved`    | `(value: string) => void`                     | Runs after a save. |
| `onError`    | `(error: unknown) => void`                    | Runs after a failed save. |

| Return   | Type                                | Description |
| -------- | ----------------------------------- | ----------- |
| `draft`  | `Ref<string>`                       | The text being edited. Bind it to the field. |
| `value`  | `Readonly<Ref<string>>`             | The last saved value. |
| `status` | `Readonly<Ref<InlineEditStatus>>`   | `idle`, `saving`, `saved`, `invalid`, or `error`. |
| `error`  | `Readonly<Ref<string \| undefined>>` | The message of `invalid` or `error`. |
| `dirty`  | `ComputedRef<boolean>`              | `true` when the draft has edits beyond the saved or in-flight value. |
| `commit` | `() => Promise<boolean>`            | Validates and saves the draft. |
| `cancel` | `() => void`                        | Puts the saved value back. |

## Related

- [Markdown Editor](/docs/ui/markdown-editor) edits a whole document in place.
- [Sync Status](/docs/ui/sync-status) shows the save state of a page.
