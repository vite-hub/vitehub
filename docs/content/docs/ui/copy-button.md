---
title: Copy Button
description: "Copy a command, an ID, or a link with one button that confirms in place and announces the result."
navigation.order: 16
navigation.group: Parts
icon: i-lucide-copy
---

`CopyButton` copies text to the clipboard. After a copy its icon swaps to a check for 2 seconds, its label changes to "Copied", and it tells screen readers "Copied". It is a ui-sdk `Button`: ghost, small, and icon-only unless you give it a label.

::example{name="CopyButtonExample" height=8}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="copy-button"}
::

### Vue package

Install `@vite-hub/ui` as described in [Installation](/docs/ui/installation). The Nuxt module auto-imports `CopyButton`. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { CopyButton, useCopy } from "vite-hub/ui";
```

## Usage

Pass the text as `value`, or a function when the text is expensive or loads asynchronously. Name an icon-only button with `aria-label` so a screen reader says what it copies. Pass `icon` for a custom idle icon (the check still shows after a copy), `duration` to change how long the check shows in ms, and `preload` to call a function `value` on pointer enter or focus:

```vue
<template>
  <CopyButton value="pnpm add vite-hub" aria-label="Copy the install command" />
  <CopyButton :value="runId" label="Copy run ID" size="xs" />
  <CopyButton :value="pageUrl" icon="i-lucide-link" label="Copy link" variant="outline" :duration="4000" />
  <CopyButton :value="() => $fetch('/raw/page.md', { responseType: 'text' })" preload label="Copy page" variant="outline" />
</template>
```

While a function `value` loads, the button shows the loading icon. With `preload`, each hover or focus loads the text once for the next click; if that load fails, the click calls the function again. Without `preload`, the function runs only on click.

## Join a field group

Add `data-field-group` to `UFieldGroup` so `CopyButton` joins the controls next to it, as a `UButton` does. The corners that touch another control are square, and the controls share one border. Use this for a split button, such as a copy button with a menu of more actions:

```vue
<template>
  <UFieldGroup data-field-group>
    <CopyButton :value="pageMarkdown" label="Copy page" variant="outline" />
    <UDropdownMenu :items="items">
      <UButton icon="i-lucide-chevron-down" variant="outline" aria-label="More page actions" />
    </UDropdownMenu>
  </UFieldGroup>
</template>
```

## Copy from a menu

A menu item that copies is not a button. Use `useCopy()`, the same clipboard logic, and confirm with a toast:

```ts
import { createToaster } from "@ui-sdk/vue/toast";
import { useCopy } from "vite-hub/ui";

const toast = createToaster();
const { copy } = useCopy();

const items = [{
  label: "Copy link",
  icon: "i-lucide-link",
  onSelect: async () => {
    if (await copy(location.href)) toast.success("Link copied");
  },
}];
```

`copy(value)` resolves to `true` when the text is on the clipboard, and `false` when the browser refused. It never rejects. `copied` and `failed` stay `true` for 2 seconds, or for the `duration` that you pass in ms. A ref or a getter is read at each copy.

## Animation

`CopyButton` uses the [Motion](/docs/ui/motion) helpers (`SwapIcon`, `MorphText`, and `ring`): after a copy the icon blurs out, the check draws in, a visible label morphs to `copiedLabel` (`"Copied"` by default), and the button rings once before reverting after `duration` ms without a ring. While a function `value` loads, the spinner draws in. Nothing animates on page load, and under reduced motion the icon and label crossfade in 150ms with no ring.

Without Vue, call `swapIcon(container, icon, { enter: "draw" })`, `morphText(label, "Copied")`, and `ring(button)` from `@vite-hub/ui/motion`.

## Features

- The icon swaps from `copy`, or the `icon` prop, to `copyCheck` of Nuxt UI's `appConfig.ui.icons`, so the button follows the theme.
- The button announces "Copied" or "Copy failed" through a polite live region. Inside a dialog, the region is in the dialog, so the screen reader still reads it.
- Outside a secure context, such as a dev server on a LAN address, the clipboard API is missing or refuses. The button then copies with the older `document.execCommand("copy")`.
- A clipboard that the browser blocks does not throw. The button keeps the copy icon, announces "Copy failed", and emits `error`.
- A function `value` that returns a promise copies through a `ClipboardItem` where the browser has one, so Safari accepts the write after the click. With `preload`, the click writes the text that already loaded, or passes the pending load to the `ClipboardItem`.

## Accessibility

The button is named "Copy" when it has no label and no `aria-label`. Give an icon-only button an `aria-label` that names the thing, such as "Copy run ID", when more than one copy button is on the page. An `aria-label` does not change after a copy. A button named by its label reads "Copied" until `duration` ends. The result is also announced, so focus stays where it is.

## API Reference

### CopyButton

Renders a ui-sdk `Button` with `data-slot="copy-button"`, and `data-copied` for `duration` ms after a copy. Its leading slot holds a `SwapIcon` in `data-slot="swap-icon"`: the copy icon, the spinner while the text loads, or the check. Other attributes, such as `class` and `color`, pass to the button.

#### Props

| Prop        | Type                                                   | Default   | Description                                                              |
| ----------- | ------------------------------------------------------ | --------- | ------------------------------------------------------------------------ |
| `value`     | `string \| (() => string \| Promise<string>)`          | Required  | The text to copy, or a function that returns it.                         |
| `label`     | `string`                                               |           | A visible label. Without one, the button shows only the icon.            |
| `copiedLabel` | `string`                                             | `"Copied"` | The label for `duration` ms after a copy, when the button has a label.  |
| `icon`      | `string`                                               |           | The icon before a copy, such as `i-lucide-link`. Defaults to the theme's `copy` icon. |
| `ariaLabel` | `string`                                               |           | The accessible name. Defaults to the label, or "Copy".                   |
| `size`      | `"xs" \| "sm" \| "md" \| "lg" \| "xl"`                 |           | The button size. Defaults to the theme size, `sm`.                       |
| `variant`   | `"ghost" \| "outline" \| "soft" \| "subtle" \| "solid" \| "link"` | `"ghost"` | The button variant. Use `outline` beside a primary action.     |
| `duration`  | `number`                                               | `2000`    | How long, in ms, the check shows after a copy.                           |
| `preload`   | `boolean`                                              | `false`   | Call a function `value` on pointer enter and on focus, so the click copies text that already loaded. |

#### Events

| Event   | Payload | Description                                   |
| ------- | ------- | --------------------------------------------- |
| `copy`  | None    | The text is on the clipboard.                 |
| `error` | None    | The browser refused the write, or the function `value` failed. |

### useCopy

`useCopy(options?: { duration?: MaybeRefOrGetter<number> }): { copy, copied, failed }`

| Return   | Type                                     | Description                                          |
| -------- | ---------------------------------------- | ---------------------------------------------------- |
| `copy`   | `(value: CopyValue) => Promise<boolean>` | Writes the text. Resolves to `true` when it copied.  |
| `copied` | `Readonly<Ref<boolean>>`                 | `true` for `duration` ms after a copy.               |
| `failed` | `Readonly<Ref<boolean>>`                 | `true` for `duration` ms after a refused copy.       |

## Related

See [Code Block](/docs/ui/code-block), which uses `CopyButton` for `CodeBlockCopyButton`.
