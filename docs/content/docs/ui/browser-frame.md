---
title: Browser Frame
description: "Show a rendered page, an iframe, or inline content in a browser window with reload, the address, a phone switch, and pixel rulers."
navigation.order: 46
navigation.group: Agent work
icon: i-lucide-app-window
---

`BrowserFrame` puts a page in a browser window: a bar with Reload, the address, a desktop and phone switch, pixel rulers, and Open in a new tab. The page is the default slot, an `<iframe>` or inline content. The body is a [`DeviceFrame`](/docs/ui/device-frame), so the phone view gives the page a phone's CSS pixels, scaled down to fit, and its edges resize it.

::example{name="BrowserFrameExample" flush height=32}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="browser-frame"}
::

### Vue package

```ts
import { BrowserFrame } from "vite-hub/ui";
```

To own the source, run `npx shadcn-vue@latest add https://vitehub.dev/r/browser-frame.json`. It installs to `components/vitehub/browser-frame/`.

## Usage

Give the frame a height. It fills its parent, and the page fills the frame.

```vue
<script setup lang="ts">
import { ref } from "vue";
import type { BrowserFrameViewport } from "vite-hub/ui";

const viewport = ref<BrowserFrameViewport>("desktop");
const rulers = ref(false);
const reloads = ref(0);
</script>

<template>
  <BrowserFrame v-model:viewport="viewport" v-model:rulers="rulers" url="example.com/blog/hello" href="https://example.com/blog/hello" @reload="reloads++">
    <iframe :key="reloads" src="https://example.com/blog/hello" title="Hello" style="border: 0; height: 100%; width: 100%" />
  </BrowserFrame>
</template>
```

`viewport` and `rulers` work without `v-model` too: the frame then keeps them itself, and starts from `default-viewport` and `default-rulers`. The frame does not load or reload the page. It emits `reload`, and `loading` shows a spinner on the button and disables it.

## Controls

`controls` lists the parts of the bar. The default is `["reload", "address", "viewport", "rulers", "open"]`. Add `"dots"` for the three window dots of a desktop window. `["address"]` is a plain address bar, and `[]` with no bar slot shows the page alone. Open in a new tab shows only with an `href`. The list only picks what shows: the order of the bar is fixed.

```vue
<template>
  <BrowserFrame :controls="['dots', 'address']" url="example.com">
    <template #address-trailing><span>Draft</span></template>
    <p>Inline content</p>
  </BrowserFrame>
</template>
```

Put your own controls in `#start`, `#actions`, and `#end`. The address takes an icon in `#address-leading` and a badge in `#address-trailing`.

The default slot receives `{ viewport, width, height, scale }`: the viewport, the page's size in CSS pixels, and how much the frame scales it down to fit. Multiply a position inside the page by `scale` to draw a highlight over it from outside the frame.

## Rulers

The rulers show pixels above and beside the page, the page's size at the end of the top ruler, and a tick for each entry of `breakpoints` that fits. The tick of the widest breakpoint that fits is taller. `breakpoints` defaults to `DEVICE_FRAME_BREAKPOINTS`.

## Accessibility

The bar is a `group` with a label. Each control is a button with a label and a tooltip; the viewport buttons and Rulers expose `aria-pressed`, and Reload sets `aria-busy` while `loading`. Open in a new tab is a link. The rulers are decoration and hidden from assistive technology, and the size beside them is text. On touch screens the controls grow to 44 pixel targets. The spinner stays still under reduced motion.

## API Reference

### BrowserFrame

Renders a `div` with `data-slot="browser-frame"`, `data-viewport`, and `data-rulers` while the rulers show.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `url` | `string` | | The text of the address. |
| `href` | `string` | | The link of Open in a new tab. Without it, the bar has no such button. |
| `loading` | `boolean` | `false` | Shows a spinner on Reload and disables it. |
| `controls` | `BrowserFrameControl[]` | `["reload","address","viewport","rulers","open"]` | The parts of the bar: `dots`, `reload`, `address`, `viewport`, `rulers`, `open`. |
| `viewport` | `"desktop" \| "mobile"` | | The size of the page, for `v-model:viewport`. |
| `defaultViewport` | `"desktop" \| "mobile"` | `"desktop"` | The first size when you do not bind `viewport`. |
| `rulers` | `boolean` | | Shows the rulers, for `v-model:rulers`. |
| `defaultRulers` | `boolean` | `false` | Shows the rulers at the start when you do not bind `rulers`. |
| `breakpoints` | `DeviceFrameBreakpoint[]` | | The ticks on the top ruler. Defaults to `DEVICE_FRAME_BREAKPOINTS`. |
| `label` | `string` | `"Browser"` | The name of the bar. |
| `reloadLabel` | `string` | `"Reload"` | The name of Reload. |
| `viewportLabel` | `string` | `"Viewport"` | The name of the viewport switch. |
| `rulersLabel` | `string` | `"Rulers"` | The name of the rulers button. |
| `openLabel` | `string` | `"Open in a new tab"` | The name of the link. |

#### Events

| Event | Payload | Description |
| --- | --- | --- |
| `reload` | | Reload was pressed. |
| `update:viewport` | `"desktop" \| "mobile"` | The viewport switch changed. |
| `update:rulers` | `boolean` | The rulers button was pressed. |

#### Slots

| Slot | Description |
| --- | --- |
| `default` | The page. Receives `{ viewport, width, height, scale }`. |
| `start` | Controls at the start of the bar, after the dots. |
| `actions` | Controls between the address and the viewport switch. |
| `end` | Controls at the end of the bar. |
| `address-leading` | The icon of the address. The default is a globe. |
| `address-trailing` | A badge at the end of the address. |
