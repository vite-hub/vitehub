---
name: vitehub-ui
description: Build Vue or Nuxt interfaces with ViteHub UI. Use when you add a dialog, menu, select, tabs, form field, or any other part from `@vite-hub/kit`, style one, or install an item from the `@vitehub` registry.
---

# ViteHub UI

ViteHub UI has three layers. Each change goes to one of them:

| Layer | Where | Change it when |
| --- | --- | --- |
| Behavior | `@vite-hub/kit/<part>` (ui-sdk underneath) | keys, focus, or ARIA are wrong. Fix it upstream, never in the app |
| Look | the style family CSS and the tokens | a color, a radius, or a spacing is wrong |
| Your copy | files that `shadcn-vue add` wrote into the app | the app needs different markup or a variant |

## Use a part

1. Import the part from its own entry: `import { Dialog, DialogTrigger, DialogContent } from "@vite-hub/kit/dialog"`. There is no root entry. In Nuxt, add `@vite-hub/kit/nuxt` to `modules` and the parts auto-import.
2. Compose the parts the way the ui-sdk docs show (https://ui-sdk.dev). Props, events, and slots are ui-sdk's.
3. Check the result in a browser, with the keyboard: Tab, Enter, Escape, and the arrow keys.

## Style a part

- The look lives in CSS that targets `[data-slot="<part>"]` and state attributes such as `data-open`, `data-checked`, `data-highlighted`, and `data-disabled`. Style through those selectors, or through utility classes, which win over the family because it sits in the `components` layer.
- Take every color from the shadcn tokens: `var(--background)`, `var(--foreground)`, `var(--primary)`, `var(--muted-foreground)`, `var(--accent)`, `var(--border)`, `var(--input)`, `var(--ring)`. A new theme is new token values, never new selectors.
- Buttons take `data-variant="solid"` for the main action, `data-variant="ghost"` for toolbar and row actions, and `data-variant="destructive"`. The default is the outline button.
- Focus is the family's job: one 2px ring of `--ring`. Leave focus styles out of the app.

## Install from the registry

The `@vitehub` registry speaks the shadcn-vue format. Add it to `components.json` once:

```json
{ "registries": { "@vitehub": "https://vitehub.dev/r/{name}.json" } }
```

Then run `npx shadcn-vue@2.9 add @vitehub/<item>`, or pass the item URL. Install `@vitehub` items only: a stock shadcn-vue item brings Reka UI back into the app. A new app can start from `npx shadcn-vue@2.9 init --preset https://vitehub.dev/r/base.json`.

- `@vitehub/base`: the preset. It adds `theme` and `core`.
- `@vitehub/theme`: the tokens, written into the app's CSS.
- `@vitehub/core`: `vitehub.css` (the ui-sdk base CSS and the `--vh-*` tokens) and the live region helper. Every component item imports it.
- `@vitehub/status`, `@vitehub/copy-button`, `@vitehub/sync-status`, `@vitehub/connection-status`, `@vitehub/progress`, `@vitehub/drop-field`, `@vitehub/hold-to-delete`, `@vitehub/avatar-stack`, `@vitehub/marker`, `@vitehub/relative-time`, `@vitehub/filter-search`, `@vitehub/device-frame`: Vue components. shadcn-vue writes them to `components/vitehub/<item>/`. Import from that folder, for example `import { CopyButton } from "@/components/vitehub/copy-button"`.
- `@vitehub/motion`: `MorphText`, `RollNumber`, `SwapIcon`, and `MotionList`. The motion engine stays in npm: these items, and Progress, DropField, and HoldToDelete, add `@vite-hub/ui` and import `@vite-hub/ui/motion`. RelativeTime and FilterSearch also add `@vite-hub/ui`: they import the clock and the Choices parts from `@vite-hub/ui/headless`. An element other than the default one goes in the `#render` slot: bind `props` and render `children`.
- `@vitehub/code-block`: the code block parts. It installs no highlighter: for Shiki colors, add `@vite-hub/ui` and give each line the nodes of `useHighlightedCode` from `@vite-hub/ui/highlight`. Use `tone="error"` for failed output and `kind` on `CodeBlockLine` for `added`, `removed`, and `highlighted` lines.
- `@vitehub/code-view`: `PatchDiff`, `MultiFileDiff`, `FileDiff`, `FileView`, `UnresolvedFile`, and `CodeView`. They add `@vite-hub/ui` and load the Pierre engine from `@vite-hub/ui/diffs` when the first one renders. The patch parsers, such as `parsePatchFiles`, come from `@vite-hub/ui/diffs` too.
- `@vitehub/file-tree`: `FileTree`, with `v-model:selected-path` or `default-selected-path`. `useFileTree` and `useFileTreeSelection` come from `@vite-hub/ui/file-tree`.
- `@vitehub/select`, `@vitehub/combobox`, `@vitehub/switch`, `@vitehub/checkbox`, `@vitehub/radio-group`, `@vitehub/popover`, `@vitehub/calendar`, `@vitehub/date-input`, `@vitehub/time-input`, `@vitehub/number-input`, `@vitehub/tags-input`: the form parts. Bind each with `v-model`, or start it with `default-value`. Select, Combobox, and RadioGroup take `items` as strings or `{ label, value, description?, disabled? }`. Combobox takes `multiple` for chips and `creatable` with a `create` event. Popover's trigger takes another element, such as a Button, in its `#render` slot.
- `@vitehub/markdown`: `Markdown`, with `value`, `components`, `plugins`, `options`, and `streaming`. A code fence renders with the `@vitehub/code-block` parts and an image with a preview dialog. Pass `components` to replace an element, such as `{ pre: MyCode }`. It adds `@vite-hub/ui` and loads the renderer from `@vite-hub/ui/markdown`.
- `@vitehub/markdown-editor`: `MarkdownEditor`, with `v-model` or `default-value`, `upload` (a Blob upload route or a function), and `@error` with `{ error, file }` when an upload fails. It adds Tiptap and loads the editor state from `@vite-hub/ui/editor`.
- `@vitehub/comments`: `CommentPin`, `CommentSelectionBar`, `CommentSend`, `CommentFilters`, `CommentList`, and `CommentToolbar`. The list, filters, and toolbar read the state of `useComments()` from `@vite-hub/ui/headless`: pass it as `comments`, or call `provideComments()` once. `CommentPin` takes `number`, and `CommentList` emits `select` with `{ thread }`. Import `CommentComposer`, `CommentThread`, `CommentPanel`, and `CommentLayer` from `@vite-hub/ui`.
- `@vitehub/chat`: `Chat`, with `messages` and `status` from AI SDK `useChat()`, a `composer` slot, and the `MessageScroller` parts it builds on. `manualScroll` stops it from following new content, and `jumpOnPrepend` stops it from keeping the view on prepend. It renders `@vitehub/chat-message`, which renders `@vitehub/message-parts` with `@vitehub/markdown`.
- `@vitehub/chat-session`: `ChatSession`, a titled `Chat` for one saved session.
- `@vitehub/tool-list`: `ToolList`, with `tools` and `calls`. It emits `select` with `{ tool }` and draws icons only through its `#icon` slot.
- `@vitehub/chat-app`: a block with a session list, `ChatSession`, and `PromptInput`.
- `@vitehub/trace`: `Trace`, `TraceLine`, `TraceIcon`, `TraceTitle`, `TraceDescription`, and the `TraceCollapsible` parts. It installs no CodeMirror and no `@vite-hub/ui`.
- `@vitehub/trace-run`: `TraceRun`, which shows a run and its steps. It adds `@vitehub/trace` and `@vitehub/code-block` for the step attributes.
- `@vitehub/agent-session`: `AgentSession`, `AgentSessionTitle`, `AgentSessionTimeline`, `AgentSessionWorkGroup`, `AgentSessionDetailsSection`, and `AgentSessionDetailsRow`. Each surface gives `icon` as a component, such as a Lucide icon. A row's icon goes in its `#icon` slot. It adds `@vitehub/markdown` for the assistant turns.
- `@vitehub/example-<item>`: one usage example for each component.
