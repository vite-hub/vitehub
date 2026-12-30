---
title: Installation
description: "Install ViteHub UI in Vue, React or Svelte, or use the Vue package in Nuxt."
seo.title: Install the ViteHub UI AI components
navigation.title: Installation
navigation.order: 7
navigation.group: AI components
icon: i-lucide-package
---

Choose how you want to install a component. The registry copies source files into a Vue, React or Svelte app. For the Vue package and Nuxt auto-imports, skip to [Dependencies](#dependencies).

## Install from the registry

Start with a TypeScript app that uses Tailwind CSS 4 and has a shadcn `components.json`. Run the commands from the app root. The theme sets global colors and radii. If you already have a shadcn theme, keep it and omit the theme item.

::ui-registry
:::ui-setup{name="vue"}
Add this entry to `registries` in `components.json`:

```json
{ "@vitehub": "https://vitehub.dev/r/{name}.json" }
```

```bash
pnpm dlx shadcn-vue@2.9.0 add @vitehub/theme @vitehub/example-button
```

```vue [src/App.vue]
<script setup lang="ts">
import ButtonExample from "@/components/vitehub/example-button/ButtonExample.vue"
</script>

<template>
  <ButtonExample />
</template>
```
:::

:::ui-setup{name="react"}
Add this entry to `registries` in `components.json`:

```json
{ "@vitehub": "https://vitehub.dev/r/react/{name}.json" }
```

```bash
pnpm dlx shadcn@4.24.1 add @vitehub/theme @vitehub/example-button
```

```tsx [src/App.tsx] fragment
import { ButtonExample } from "@/components/vitehub/example-button/ButtonExample"

export default function App() {
  return <ButtonExample />
}
```
:::

:::ui-setup{name="svelte"}
Use the item URLs directly. Accept the stylesheet changes when the CLI prompts you. For SvelteKit 3, create `components.json` by hand if the CLI cannot detect the project:

```json [components.json]
{
  "$schema": "https://shadcn-svelte.com/schema.json",
  "tailwind": { "css": "src/app.css", "baseColor": "neutral" },
  "aliases": {
    "components": "$lib/components",
    "utils": "$lib/utils",
    "ui": "$lib/components/ui",
    "hooks": "$lib/hooks",
    "lib": "$lib"
  },
  "typescript": true,
  "registry": "https://shadcn-svelte.com/registry"
}
```

```bash
pnpm dlx shadcn-svelte@1.8.2 add https://vitehub.dev/r/svelte/theme.json https://vitehub.dev/r/svelte/example-button.json
```

```svelte [src/routes/+page.svelte]
<script lang="ts">
  import ButtonExample from "$lib/components/vitehub/example-button/ButtonExample.svelte"
</script>

<ButtonExample />
```
:::

Use your app's components alias in the import. You should see a row of buttons, including **Deploy** and a loading **Saving** button. Each component imports the core styles. The theme sets variables. To color the page itself, add this rule to your global stylesheet:

```css
@layer base {
  body { background: var(--background); color: var(--foreground); }
}
```

### Registry examples

Select a component to see its installed files and, where available, API names. To install just the component, remove `example-` from the last item in the command.

::

The rest of this page covers the Vue package and Nuxt module. You need Node.js 24.15 or newer. The package is pre-1.0. Pin its version and read the changes before you upgrade.

## Dependencies

| Package                                   | Required for                                              |
| ----------------------------------------- | --------------------------------------------------------- |
| `vue`                                     | All entry points.                                         |
| `ai`                                      | All entry points. Components use AI SDK types. |
| `@ai-sdk/vue`                              | `useChat()` and other Vue helpers. Optional when the app has its own state. |
| `@vite-hub/kit`                           | The styles of the ui-sdk components that the parts render. |
| `@nuxt/ui` and `tailwindcss`              | Optional. Only an app that also renders Nuxt UI components. See [Nuxt UI apps](#nuxt-ui-apps). |
| `vite` and `@vitejs/plugin-vue`           | The `vite-hub/ui/vite` plugin.                           |
| `vite-hub`                                | All entry points: the `vite-hub/ui` paths. In Nuxt, `vite-hub/nuxt` gives the components their Nuxt runtime. |
| `@iconify-json/lucide`                    | Nuxt. `vite-hub/nuxt` adds the component icons to the `@nuxt/icon` client bundle. |

The styled components render ui-sdk components, so they need no Nuxt UI. `vite` is an optional peer, so an app that uses only the headless entry does not need it.

## Install in Nuxt

Install the package and its peers:

```bash [commands/install-nuxt]
pnpm add vite-hub @vite-hub/ui @vite-hub/kit ai vue
```

Add ViteHub to `nuxt.config.ts`:

```ts [nuxt/nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
});
```

`vite-hub/nuxt` auto-imports public components such as `Chat`, `Markdown`, and `Trace`, and installs their runtime plugin. The components render ui-sdk parts, so they need the kit styles. When the app installs `@vite-hub/kit`, `vite-hub/nuxt` loads them: the kit tokens, the kit `default` family, and the ViteHub UI core styles. The tokens go in the `theme` layer, so your own tokens, such as a pasted shadcn theme, win. A stylesheet that still imports these files keeps working. If the app also renders Nuxt UI, see [Nuxt UI apps](#nuxt-ui-apps).

For explicit imports, import every component from `vite-hub/ui`. A production build keeps only the components that the app uses. Only `MarkdownEditor` (`vite-hub/ui/markdown-editor`), `EditorPreview` (`vite-hub/ui/editor-preview`) and the workspace parts (`vite-hub/ui/workspace`) have their own entries, because their dependencies are large. The share links (`vite-hub/ui/playground`) have their own entry too, because they load without the components.

## Install in Vue with Vite

Install the package, its peers, and Vite:

```bash [commands/install-vite]
pnpm add vite-hub @vite-hub/ui @vite-hub/kit ai vue
pnpm add -D vite @vitejs/plugin-vue
```

Add the Vite plugin after the Vue plugin:

```ts [vite/vite.config.ts]
import vue from "@vitejs/plugin-vue";
import viteHubUI from "vite-hub/ui/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue(), ...viteHubUI()],
});
```

Register the ViteHub UI Vue plugin:

```ts [vite/src/main.ts]
import { createViteHubUI } from "vite-hub/ui";
import { createApp } from "vue";
import App from "./App.vue";
import "./assets/main.css";

createApp(App).use(createViteHubUI()).mount("#app");
```

Load the kit style family before the package styles:

```css [vite/src/assets/main.css]
@layer theme, base, kit, comark, components, utilities;
@import "@vite-hub/kit/styles/tokens.css";
@import "@vite-hub/kit/styles/default.css" layer(kit);
@import "vite-hub/ui/styles.css";
```

The Vite plugin does not register components. Import them where you use them:

```vue [vite/src/components/Example.vue]
<script setup lang="ts">
import { Chat } from "vite-hub/ui";
</script>
```

These pages use Nuxt auto-imports. In Vue with Vite, import each component.

### Vite plugin options

| Option   | Type                            | Purpose                                                  |
| -------- | ------------------------------- | -------------------------------------------------------- |
| `comark` | `false \| { prose?: boolean }`  | Options for the Comark plugin. Set `false` to remove it. |

## Verify the setup

In Nuxt, replace `app.vue` with this example. In Vue with Vite, put the
template in `App.vue` and import `Markdown` from `vite-hub/ui`:

```vue [nuxt/app.vue]
<template>
  <Markdown value="**ViteHub UI is ready.**" />
</template>
```

Start your application and open it in the browser. You should see
**ViteHub UI is ready.** in bold. If the component is missing, check the Nuxt
modules or the Vue import. If it appears without styles, check the CSS imports.

Next, follow the [chat tutorial](/docs/ui/chat-tutorial) to show a chat message,
or pick a [Console block](/docs/ui/blocks/chat-app). Connecting a model or chat
endpoint is a separate step.

## Nuxt UI apps

The parts render ui-sdk components, not Nuxt UI components. They do not use components that the app registers, such as `UButton`. In a Nuxt app with the `@nuxt/ui` module, `vite-hub/nuxt` loads the scoped kit family for you. Put the parts inside an element with the `ui-sdk` class, as below. In Vue with Vite, load the scoped kit family, `@vite-hub/kit/styles/default.scoped.css`, instead of `default.css`. It styles only the elements inside an element with the `ui-sdk` class, so the component styles of Nuxt UI stay as they are outside it:

```css [nuxt/nuxt-ui/assets/css/main.css]
@layer theme, base, kit, comark, components, utilities;
@import "tailwindcss";
@import "@nuxt/ui";
@import "@vite-hub/kit/styles/tokens.css";
@import "@vite-hub/kit/styles/default.scoped.css" layer(kit);
@import "vite-hub/ui/styles.css";
```

```vue [nuxt/nuxt-ui/app/pages/support.vue]
<template>
  <section class="ui-sdk">
    <Chat :messages="messages" />
  </section>
</template>
```

`tokens.css` is global, not scoped. It sets the shadcn/ui names and the `--ui-*` text, background, border, and status tokens on `:root`, so Nuxt UI's colors take the ViteHub values on the whole page. Only the component rules of the kit family stay inside the scope root.

If only one lazy page uses the parts, set `vitehub: { ui: false }` in `nuxt.config.ts`. This skips the global UI plugin, component auto-imports, and styles. For the support page above, add `import { Chat } from '@vite-hub/ui'` to its `<script setup>` block. Keep the layer order line first in the app stylesheet. Move the tokens and scoped kit imports into the page’s `<style>` block and import `@vite-hub/ui/styles/core.css` there in place of the global `vite-hub/ui/styles.css` import.

Put no Nuxt UI component inside a scope root. Write the layer order line first, or the kit styles win over the utility classes. A dialog, menu, or tooltip of a part stays inside its scope root.

## Icons

The parts read their icons by name. A name that Nuxt UI has, such as `close` or `check`, comes from Nuxt UI's `appConfig.ui.icons`, so the parts follow the same icon set as Nuxt UI's own components. A name that Nuxt UI does not have, such as `edit` or `delete`, comes from `appConfig.viteHubUI.icons`. The default icons use Lucide and MingCute.

The parts draw their default icons. To draw other names, such as `i-ph-trash`, pass a component with `iconComponent`. It gets the icon name in its `name` prop.

```ts [nuxt/icons/app/app.config.ts]
export default defineAppConfig({
  ui: {
    icons: { check: "i-ph-check", close: "i-ph-x" },
  },
  viteHubUI: {
    icons: { delete: "i-ph-trash", edit: "i-ph-pencil-simple", reopen: "i-ph-arrow-counter-clockwise" },
  },
});
```

The Nuxt module reads both for you and follows changes to the app config. A name in `viteHubUI.icons` wins over the same name in `ui.icons`, for the ViteHub parts only. The module cannot take a component from `nuxt.config`, so to draw names outside Lucide, install `createViteHubUI({ iconComponent })` in a Nuxt plugin with the `Icon` component of `@nuxt/icon`. Pass the same `motion` that you set in `nuxt.config` too, because the second install replaces it.

In Vue with Vite, pass one object with all the names, and the component that draws them. A ref or a getter keeps the names reactive:

```ts [vite/icons/src/main.ts] fragment
import { createViteHubUI } from "vite-hub/ui";
import { defineComponent, h } from "vue";

const ClassIcon = defineComponent({
  props: { name: { type: String, required: true } },
  setup: props => () => h("span", { "class": props.name, "aria-hidden": "true" }),
});

app.use(createViteHubUI({ iconComponent: ClassIcon, icons: { delete: "i-ph-trash", edit: "i-ph-pencil-simple" } }));
```

| Name | Source | Default | Used by |
| --- | --- | --- | --- |
| `arrowLeft` | Nuxt UI | `i-lucide-arrow-left` | Back button of `CommentThread` |
| `arrowUp` | Nuxt UI | `i-mingcute-arrow-up-line` | Send button of `CommentComposer` |
| `check` | Nuxt UI | `i-lucide-check` | Resolve button of `CommentThread` |
| `chevronLeft` | Nuxt UI | `i-lucide-chevron-left` | Previous picture of a comment's image preview |
| `chevronRight` | Nuxt UI | `i-lucide-chevron-right` | Next picture of a comment's image preview |
| `close` | Nuxt UI | `i-lucide-x` | Close button of `CommentThread` and image previews, remove button of attachments |
| `copy` | Nuxt UI | `i-lucide-copy` | `CopyButton` before a copy |
| `copyCheck` | Nuxt UI | `i-lucide-check` | `CopyButton` after a copy |
| `external` | Nuxt UI | `i-lucide-external-link` | Open button of image previews |
| `file` | Nuxt UI | `i-lucide-file` | Attachments that are not images |
| `plus` | Nuxt UI | `i-mingcute-add-line` | Attach button of `CommentComposer` |
| `reload` | Nuxt UI | `i-lucide-refresh-cw` | No part. `PromptInputSubmit` draws a Lucide icon; its default slot replaces it. |
| `stop` | Nuxt UI | `i-lucide-square` | No part. `PromptInputSubmit` draws a Lucide icon; its default slot replaces it. |
| `comment` | ViteHub | `i-mingcute-chat-1-line` | `CommentTrigger` draws the MingCute bubble and fills it in comment mode. Use its `icon` slot or the `mode-icon` slot of `CommentToolbar` to replace it. |
| `commentList` | ViteHub | `i-lucide-list` | No part. `CommentToolbar` draws a Lucide icon; its `list-icon` slot replaces it. |
| `commentPage` | ViteHub | `""` | The page tab uses the same bubble when it has no authors to show. Set this name to override it. The separate toolbar button uses the `page-icon` slot. |
| `delete` | ViteHub | `i-lucide-trash-2` | Delete button of a comment |
| `edit` | ViteHub | `i-lucide-pencil` | Edit button of a comment |
| `reopen` | ViteHub | `i-lucide-rotate-ccw` | Reopen button of a resolved `CommentThread` |

In Nuxt, Nuxt UI fills `appConfig.ui.icons` with its own defaults, so a Nuxt UI name shows Nuxt UI's icon, such as `i-lucide-arrow-up-right` for `external`. The default in the table applies when nothing sets the name. The module draws icons with `Icon` from `@nuxt/icon` when available. The composer draws its built-in MingCute icons directly without a local collection or a network request.

## Shared controls

Import `Button`, `Icon`, `Tooltip` and `TabList` from `vite-hub/ui`. Use a button for an action and set `to` for a link. In Nuxt the link uses Nuxt Link. In Vue it uses an anchor unless you pass a router link to `createViteHubUI({ linkComponent })`.

```vue [components/GuideLink.vue]
<script setup lang="ts">
import { Button, Icon } from "vite-hub/ui";
</script>

<template>
  <Button to="/guide" label="Read the guide" size="sm">
    <template #trailing><Icon name="i-lucide-arrow-right" /></template>
  </Button>
</template>
```

Put a leading icon in the `icon` slot and a trailing icon in `trailing`. The button sizes both. Give an icon-only button an `aria-label`. A tooltip can add a hint to the button on focus or hover.

### Reference

#### Props

| Prop | Use |
| --- | --- |
| `name` | Icon name for the installed icon component. Icons are decorative by default. |
| `label` | Button text when the default slot is empty. |
| `type` | Native button type. Defaults to `button`. |
| `variant` | Button style. Choose `outline` (default), `solid`, `soft`, `ghost`, `link` or `destructive`. |
| `size` | Button size. Icons use 14px for `xs` and `sm`, 16px for `md` (default) and 18px for `lg`. |
| `to` | Link destination. |
| `external` | Ask Nuxt Link to use an external link. |
| `loading` | Show a spinner and disable the button or link. |
| `disabled` | Disable the button or link, or close and disable a tooltip. |
| `text` | Tooltip hint for the control in the default slot. Use the `content` slot for formatted text. |
| `content` | Tooltip placement. Set `side` and `sideOffset`. The default is 6px above the control. |
| `delay` | Wait this many milliseconds on hover before showing the tooltip. |
| `items` | Tabs with a `label` and a string or number `value`. Set `aria-label` on `TabList` and render the selected panel in the app. |
| `modelValue` | Selected tab value. Use `v-model` to update the panel when the selection changes. |
| `defaultValue` | Initial tab value for an uncontrolled list. |

## Theme

The stylesheet maps its CSS variables to Nuxt UI tokens. Override them on any element to change one view:

```css [vite/theme/src/assets/main.css]
.support-chat {
  --vh-ui-border: var(--ui-border-accented);
  --vh-ui-bg-elevated: var(--ui-bg-muted);
  --vh-ui-radius: 0.375rem;
}
```

The variables are `--vh-ui-radius`, `--vh-ui-border`, `--vh-ui-border-accented`, `--vh-ui-text`, `--vh-ui-muted`, `--vh-ui-dimmed`, `--vh-ui-highlighted`, `--vh-ui-inverted`, `--vh-ui-bg`, `--vh-ui-bg-muted`, `--vh-ui-bg-elevated`, `--vh-ui-bg-accented`, `--vh-ui-primary`, `--vh-ui-ring`, `--vh-ui-error`, `--vh-ui-info`, `--vh-ui-success`, and `--vh-ui-warning`. The stylesheet sets none of them. Unset, each follows its Nuxt UI token, such as `--ui-border`, where the part renders. Without a Nuxt UI token, it follows the matching kit token, such as `--border` or `--background`, so an app that loads the kit styles themes the parts with no extra variables. So an element that sets Nuxt UI tokens, such as one with the `dark` class, themes the parts inside it.

`--vh-ui-radius` is the corner radius of framed parts, such as `CodeBlock` and `CodeView`. It defaults to Nuxt UI's `rounded-lg`, twice `--ui-radius`. Other corners, such as those of `Bubble` and `PromptInput`, derive from it, so one value changes them all.

### Design system tokens

`@vite-hub/kit/styles/tokens.css` holds the ViteHub design tokens. It sets the colors and the radius under their [shadcn/ui names](https://ui.shadcn.com/docs/theming), and the `--ui-*` tokens read those names. To change one, set its name after `tokens.css`: on `:root` for light, and on `:root.dark` for dark.

```css [nuxt/tokens/assets/css/main.css]
@import "@vite-hub/kit/styles/tokens.css";

:root {
  --radius: 0.375rem;
  --foreground: oklch(0.145 0 0);
}

:root.dark {
  --background: oklch(0.1 0 0);
}
```

| Name | Tokens that read it | Light | Dark |
| --- | --- | --- | --- |
| `--background` | `--ui-bg`, `--ui-text-inverted` | `oklch(1 0 0)` | `oklch(0.145 0 0)` |
| `--foreground` | `--ui-text-highlighted`, `--ui-bg-inverted`, `--ui-border-inverted` | `oklch(0.205 0 0)` | `oklch(0.985 0 0)` |
| `--muted` | `--ui-bg-elevated` | `oklch(0.97 0 0)` | `rgb(255 255 255 / 5%)` |
| `--muted-foreground` | `--ui-text-muted` | `oklch(0.5 0 0)` | `oklch(0.708 0 0)` |
| `--border` | `--ui-border` | `oklch(0.922 0 0)` | `rgb(255 255 255 / 10%)` |
| `--primary` | `--ui-primary` | `oklch(0.205 0 0)` | `oklch(0.985 0 0)` |
| `--popover` | `--vh-floating`, the surface of menus, popovers, and tooltips | `rgb(255 255 255 / 92%)` | `rgb(23 23 23 / 92%)` |
| `--ring` | `--vh-focus`, the focus ring and drawn comment areas | `oklch(0.588 0.158 241.966)` | `oklch(0.746 0.16 232.661)` |
| `--radius` | `--ui-radius` | `0.25rem` | `0.25rem` |

`--radius` is Nuxt UI's smallest step (`rounded-sm`), as in `@vite-hub/kit`. It is not the card radius of shadcn/ui. Nuxt UI multiplies it: buttons get 1.5 times, cards 2 times, and menus 3 times.

Do not load `@vite-hub/kit/styles/default.css` in an app with Nuxt UI. Load `default.scoped.css` instead, as [Nuxt UI apps](#nuxt-ui-apps) shows. `default.css` is ui-sdk's `web.css`, which is only for apps without Nuxt UI. It styles plain `a`, `kbd`, and `button`, shares 8 `data-slot` names with Nuxt UI, and sets Nuxt UI's own `--ui-border`, `--ui-primary`, and `--ui-radius`, with `--ui-radius` as the whole radius. Loaded together, the two restyle each other.

The other steps have no shadcn/ui name, so you set them on the token itself, in both blocks: `--ui-text`, `--ui-text-toned`, `--ui-text-dimmed`, `--ui-bg-muted`, `--ui-bg-accented`, `--ui-border-muted`, and `--ui-border-accented`. `tokens.css` also sets the status colors, such as `--ui-error`.

## Server rendering

Chat output supports Vue server rendering. Scroll observers, clipboard actions, and attachment conversion use browser APIs and work after hydration.
