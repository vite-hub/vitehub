---
title: AI components
description: "Console-ready Vue components for chat, sessions, Agent runs, and code views, from the @vite-hub/ui package."
navigation.order: 6
navigation.group: AI components
icon: i-lucide-layout-grid
---

`@vite-hub/ui` gives you the Vue and Nuxt components of the ViteHub Console. They render ui-sdk components by default, and a Nuxt UI app can pass its own. Start with a full Console block, then connect your data.

The package draws the UI. Your app sends and stores data and checks access. Every example uses fake data, makes no network requests, and shows its source below.

## A Console with the defaults

Select a session to read and reply. This example uses the default styles and layouts.

::example{name="ChatAppBlock" kit flush reset height=36}
::

[Install the package](/docs/ui/installation) and copy the [Chat app](/docs/ui/blocks/chat-app), [Code review](/docs/ui/blocks/code-review), or [Collaborative editor](/docs/ui/blocks/collaborative-editor) into your app. Each block shows how to connect real data.

## Components

::page-list{exclude="Start, AI components"}
- **Console:** [Chat app](/docs/ui/blocks/chat-app), [Code review](/docs/ui/blocks/code-review), [Collaborative editor](/docs/ui/blocks/collaborative-editor)
- **Parts:** [Message](/docs/ui/message), [Bubble](/docs/ui/bubble), [Marker](/docs/ui/marker), [Attachment](/docs/ui/attachment), [Trace](/docs/ui/trace), [Code block](/docs/ui/code-block), [Copy button](/docs/ui/copy-button), [Inline edit](/docs/ui/inline-edit), [Document header](/docs/ui/document-header), [Status](/docs/ui/status), [Empty](/docs/ui/empty), [Relative time](/docs/ui/relative-time), [Line chart](/docs/ui/line-chart), [Motion](/docs/ui/motion), [Page pill](/docs/ui/page-pill)
- **Chat:** [Chat](/docs/ui/chat), [Chat message](/docs/ui/chat-message), [Message parts](/docs/ui/message-parts), [Markdown](/docs/ui/markdown), [Markdown Editor](/docs/ui/markdown-editor), [Document Editor](/docs/ui/document-editor), [Editor Preview](/docs/ui/editor-preview), [Workbench](/docs/ui/workbench), [Prompt input](/docs/ui/prompt-input), [Filter search](/docs/ui/filter-search), [Chat session](/docs/ui/chat-session), [Agent session](/docs/ui/agent-session)
- **Collaboration:** [Comments](/docs/ui/comments), [Avatar stack](/docs/ui/avatar-stack), [Connection status](/docs/ui/connection-status), [Sync status](/docs/ui/sync-status), [Carets](/docs/ui/carets)
- **Agent work:** [Tool list](/docs/ui/tool-list), [Diff](/docs/ui/diff), [Review diff](/docs/ui/review-diff), [Pull request view](/docs/ui/pull-request-view), [Ticket view](/docs/ui/ticket-view), [Activity timeline](/docs/ui/activity-timeline), [Code view](/docs/ui/code-view), [File tree](/docs/ui/file-tree), [Device frame](/docs/ui/device-frame), [Browser frame](/docs/ui/browser-frame), [Workspace](/docs/ui/workspace)
- **Workspace:** [Workspace code](/docs/ui/workspace-code), [Workspace guide](/docs/ui/workspace-guide), [Workspace bar](/docs/ui/workspace-bar)
- **Utilities:** [Attachments](/docs/ui/attachments), [Message scroller](/docs/ui/message-scroller)
::

## Sidebar actions

Import `SidebarFooter` from `vite-hub/ui` to keep actions below a scrolling list. Put links and buttons in `#actions` and a separate control in `#trailing`. The Console puts **Add primitive** at the end of the row. The docs put the theme switch there.

The default slot holds extra rows above the buttons. The registry sidebar stacks the buttons when it collapses to icons. In a custom sidebar, set `stacked` when you collapse it.

## What each layer owns

| Concern | Owner |
| ------- | ----- |
| Message contracts and transport | AI SDK or your ViteHub Agent route |
| Scroll intent and message jumps | ViteHub headless Vue primitives |
| Tokens and basic controls | ui-sdk and `@vite-hub/kit` |
| Chat, sessions, Agent views, Markdown, attachments | ViteHub UI |
| Diffs and path-first file trees | Pierre |

The package does not send messages. Use `useChat()` from `@ai-sdk/vue` or from `vite-hub/agent/vue`, then pass its values to the components.

## Entry points

| Import                    | Use it for                                                                     |
| ------------------------- | ------------------------------------------------------------------------------ |
| `vite-hub/ui`             | Styled components, composables, and display and Pierre diff helpers. |
| `vite-hub/ui/headless`   | Message scroller and Choices input parts, without styles or Nuxt UI. |
| `vite-hub/ui/markdown-editor` | `MarkdownEditor`. It has its own entry, so pages without it never load Tiptap. |
| `vite-hub/ui/editor-preview` | `EditorPreview`, the editor beside its render. Its own entry for the same reason. |
| `vite-hub/ui/workspace` | The workspace parts and `Workspace` with the `webContainer()` and `render()` runners, for tutorials and playgrounds. `WorkspaceShell` puts the output at the side of the code (`side`), the guide over the code (`guide-top`), or the guide in a column on the left (`guide-side`). It has its own entry, so pages without it never load CodeMirror or xterm. |
| `vite-hub/ui/playground` | Share links and zips for a playground, with no UI. They run in Node too. |
| `vite-hub/ui/vite`       | Vite plugin for Vue apps. Configures Comark. |
| `vite-hub/ui/styles.css` | Stylesheet. Load it after the kit styles. |

Each `vite-hub/ui/*` path re-exports the same path of `@vite-hub/ui`.

## Use without ViteHub

The components also work in a Vue app without `vite-hub`. Install `@vite-hub/ui` and import every path from it, such as `@vite-hub/ui/vite` and `@vite-hub/ui/styles.css`:

```bash pm [commands/install-alone]
pnpm add @vite-hub/ui @nuxt/ui ai tailwindcss vue
```

```vue [alone/src/components/Example.vue]
<script setup lang="ts">
import { Markdown } from "@vite-hub/ui";
</script>

<template>
  <Markdown value="**ViteHub UI is ready.**" />
</template>
```

In Nuxt, the components get their runtime from `vite-hub/nuxt`, so a Nuxt app installs `vite-hub`.
