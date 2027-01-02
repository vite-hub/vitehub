# @vite-hub/ui

[![npm version](https://img.shields.io/npm/v/@vite-hub/ui)](https://npmx.dev/package/@vite-hub/ui)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/ui)](https://npmx.dev/package/@vite-hub/ui)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

Vue primitives for AI chat, traces, diffs, and file trees. The styled components render [ui-sdk](https://ui-sdk.dev) components, styled by the `@vite-hub/kit` style family, and render [AI SDK](https://ai-sdk.dev/) message contracts; the headless entry point provides message-scrolling behavior without the styled component layer.

`Markdown` accepts a string or a parsed Content page. Comark UI block components and document styles are bundled, so readers do not install Comark packages or assemble a component map. `vite-hub/nuxt` auto-imports the primitive; Vite apps import it from `@vite-hub/ui`.

Markdown images and image attachments use compact thumbnails with an expanded preview. The preview preserves the full aspect ratio and supports Escape, focus return, and opening the original image. Prompt attachments have a separate Remove button.

Use `useAgentAttachments({ accept, maxFiles, maxSize, onReject })` for Vue drafts. For a standalone frame, `createAttachmentList({ accepts, maxFiles, maxSize, onReject })` from `@vite-hub/ui/headless` takes an `accepts(file)` predicate. Read `files.value` for the pending files and their image previews. Call `remove(id)` to release one preview, or `clear()` when the frame closes. Vue releases the previews when the scope ends.

A custom timestamp can call `injectRelativeNow()` from `@vite-hub/ui/headless` to read the same clock as `RelativeTime`. It returns a read-only ref when the Nuxt plugin or `provideRelativeNow()` supplies a clock, otherwise `undefined`.

## Buttons and icons

Import `Button` and `Icon` from `@vite-hub/ui`. Use the kit styles. Give an icon-only button an accessible name. The icon is decorative and follows the button size. The defaults are 14px for `xs` and `sm`, 16px for `md` and 18px for `lg`.

In Nuxt a button with `to` uses Nuxt Link. In Vue it uses an anchor unless you pass a router link to `createViteHubUI({ linkComponent })`. Use `Tooltip` for a hint on an existing control and `TabList` to select an item for an external panel.

## Floating page pill

Import [`PagePill`](https://vitehub.dev/docs/ui/page-pill) from `@vite-hub/ui`. Put the main buttons in the default slot and use `<template v-if="design" #tab>` for contextual actions such as Undo, Redo and Reset. Both rows keep the dark colors of the Drop toolbar in light and dark mode.

## Sidebar footer

Import `SidebarFooter` from `@vite-hub/ui`. Put rows in the default slot, links and buttons in `#actions`, and the last action in `#trailing`. The last action sits at the far end of the row. The registry sidebar stacks the actions when it collapses to icons. In a custom sidebar, set `stacked` when you collapse it.

```vue
<SidebarFooter :stacked="collapsed">
  <template #actions>
    <a href="/settings">Settings</a>
  </template>
  <template #trailing>
    <button type="button" aria-label="Add project" @click="addProject">+</button>
  </template>
</SidebarFooter>
```

## Choose an entry point

| Import                  | Use it for                                                                                | Application responsibility                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@vite-hub/ui`          | Every styled component: chat, prompt, Markdown, session, trace, diff, file tree, comments, and the shadcn/ui part families | State, transport, persistence, routes, and authorization                                       |
| `@vite-hub/ui/headless` | Message viewport, live-edge following, prepend preservation, message jumps, `useComments()`, and the Choices input parts | Markup and styles; Nuxt UI is not required                                                     |
| `@vite-hub/ui/markdown-editor` | `MarkdownEditor`, with Tiptap | Uploads and where the Markdown is saved |
| `@vite-hub/ui/markdown` | `MarkdownRenderer`, the Comark renderer that the `markdown` item wraps. No Nuxt UI | The component map and the plugins |
| `@vite-hub/ui/message-parts` | `MessagePartsRenderer`, the comark-chat renderer that the `message-parts` item wraps. No Nuxt UI | The Markdown and file slots |
| `@vite-hub/ui/editor` | `useMarkdownEditor()`, `blobUpload()`, the editor handlers, and the ui-sdk editor menus that the `markdown-editor` item uses. No Nuxt UI | Uploads and where the Markdown is saved |
| `@vite-hub/ui/editor/core` | What the Markdown editors of React and Svelte share with no framework code in it: the toolbar and "/" menu items and rules, the upload plugin lifecycle, and the drag handle position | The editor and the menus |
| `@vite-hub/ui/workspace` | A live app in the browser: editor, terminal, preview, boot checklist, Connect, and `Workspace` with the `webContainer()` and `render()` runners, with CodeMirror and xterm | Files, tokens, and the cross-origin isolated route |
| `@vite-hub/ui/motion` | The motion layer: press, toggle, select, drag, and appear motion by role, the shared spring engine, and reduced motion. No Vue, so a plain TypeScript page or a shadow root can use it | Nothing: `createViteHubUI()` and the Nuxt module install it |
| `@vite-hub/ui/motion/core` | The same layer, where `installMotion(root, { effects })` runs only the effects that you list, such as `pressEffect`, so a small script bundles only those | Which effects the script runs |
| `@vite-hub/ui/highlight/core` | The Shiki highlighting behind Code-block with no Vue in it: `highlightCode`, and `createCodeHighlight`, where the last code you set wins | Where the lines go |
| `@vite-hub/ui/comments/core` | The comment state, thread, reply and composer logic with no Vue in it: `createCommentsCore`, `createCommentComposerCore`, and the pure helpers behind `useComments()`, `CommentThread` and `CommentReply`. React and Svelte comments are built on it | The state of the framework and the markup |
| `@vite-hub/ui/diffs/core` | The Pierre diff and file views with no Vue in it: `createPierreDiff`, `createPierreFile`, `createPierreUnresolvedFile` and `createPierreCodeView` render into a host element and skip input with the same content | The host element and when to render |
| `@vite-hub/ui/file-tree/core` | The Pierre file tree with no Vue in it: `createPierreFileTree` and `createFileTree` | The host element and the selected path |
| `@vite-hub/ui/markdown/core` | What the Markdown renderers of React and Svelte share with no framework code in it: the component map and the lines of a code fence | The renderer and the components |
| `@vite-hub/ui/markdown/string-core` | The rest for a string of Markdown: the parser plugins, the feed that shows each parse in order, and KaTeX. It is a separate entry, so a document that is already parsed never loads the parser | The renderer and the components |
| `@vite-hub/ui/playground` | Share links and zips for any playground, with no UI. It runs in Node too | Where the links and zips go |
| `@vite-hub/ui/vite`     | Vue with Vite setup                                                                       | Configures the Comark Vite plugin                                                              |
| `@vite-hub/ui/styles.css` | The styles of every part | The `@vite-hub/kit` style family: `default.css`, or `default.scoped.css` next to Nuxt UI |
| `@vite-hub/ui/styles/review.css` | Comments, connection status, device frames, the Markdown editor and collaboration carets | Review pages that would otherwise import both Comments and Core |
| `@vite-hub/ui/comment-marks.css` | Comment pins, areas, and text highlights in plain CSS, for a page or a shadow root without Vue. `styles.css` includes it | Rendering the marks with their data attributes |

Import components from the root. A production build keeps only the components that the app imports. `markdown-editor` and `workspace` have their own entries because their dependencies are large, and a chat page must not load them. The components do not need a ViteHub Agent: `Chat` and `PromptInput` render the messages and status of any AI SDK chat, such as `new Chat()` of `@ai-sdk/vue` on a route that returns `streamText().toUIMessageStreamResponse()`.

`vite-hub/nuxt` registers the `vitehub` Iconify collection, so `i-vitehub-kv` works in the `Icon` component of `@nuxt/icon`. Import `PrimitiveRail`, `PrimitiveRailGroup`, `PrimitiveRailItem`, `PrimitiveRailLayout`, and `PrimitiveRailSidebar` from `@vite-hub/ui/primitive-rail`. The `@vite-hub/docs/primitive-rail` entry keeps the docs link and icon props. Load `@vite-hub/ui/styles/primitive-rail.css` or the full `@vite-hub/ui/styles.css`.

Give the layout a parent with a height. The icon rail expands over the sidebar. The sidebar and content scroll separately. Set `--vh-rail-sidebar-width` to change the default width of 16rem. The sidebar takes at most half the layout width. In containers narrower than 40rem it moves above the page and takes at most a third of the height, unless the layout is a `drawer`. Omit the sidebar slot when the section has no list. Set `pinned` on the rail to keep its labels open in a column of its own width.

```vue
<PrimitiveRailLayout>
  <template #rail>
    <PrimitiveRail label="Sections">
      <PrimitiveRailGroup>
        <PrimitiveRailItem label="Files" current><FilesIcon /></PrimitiveRailItem>
      </PrimitiveRailGroup>
    </PrimitiveRail>
  </template>
  <template #sidebar><nav aria-label="Files"><FileList /></nav></template>
  <main><FileEditor /></main>
</PrimitiveRailLayout>
```

When each page has its own sidebar, put a `PrimitiveRailSidebar` in the page and omit the `sidebar` slot. Its content shows in the sidebar of the layout while the page is mounted. On a narrow screen, set `drawer` on the layout and bind `v-model:open` to the button that opens the sidebar. The rail stays in its column and the open sidebar shows over the page beside it. Escape or a click on the page closes it. The area over the page is a button for assistive technology. Set `close-label` to translate its name. Close the sidebar yourself when the route changes.

```vue
<PrimitiveRailLayout v-model:open="open" :drawer="narrow">
  <template #rail><AppRail /></template>
  <RouterView />
</PrimitiveRailLayout>

<!-- In a page -->
<PrimitiveRailSidebar><nav aria-label="Tables"><TableList /></nav></PrimitiveRailSidebar>
<main><TableRows /></main>
```

A rail of your own gets the same behavior from two composables. `usePrimitiveRailLayout()` returns `sidebar`, `drawer` and `open` of the layout around it, so a rail that can stay open goes back to its icons while `sidebar` is true. `usePrimitiveRailExpansion({ item })` returns `expanded` and the `events` to bind on the rail: it expands after the pointer rests on it or the keyboard focus enters it, and closes when the person chooses an item. Set `collapsed` on `PrimitiveRail` for a rail that keeps to its icons.

For narrow screens without a layout sidebar, bind `drawer` on the rail to your app’s breakpoint and `v-model:open` to a boolean ref. The same rail shows its labels in a modal drawer. Selecting a page closes it. A menu trigger with `aria-haspopup` keeps it open. Set `close-label` to translate the close button.

```vue
<button v-if="narrow" type="button" aria-haspopup="dialog" @click="open = true">Menu</button>
<PrimitiveRail v-model:open="open" :drawer="narrow" label="Sections">
  <PrimitiveRailItem label="Files" current><FilesIcon /></PrimitiveRailItem>
</PrimitiveRail>
```

The parts `Message`, `Bubble`, `Marker`, `Trace`, and `Attachment` follow the [shadcn/ui agentic components](https://ui.shadcn.com/docs/changelog/2026-10-ai-elements): the same part names and `data-slot` attributes. `Message`, `Bubble`, `Attachment`, and `PromptInput` are also `@vitehub` registry items, with the props of the ViteHub contract. Their default styles map shadcn/ui tokens to Nuxt UI tokens and live in the `components` layer of `styles.css`, so Tailwind utility classes on a part override them. Import them under another name, for example `import { Message as VhMessage } from "@vite-hub/ui"`, when the application already has a `Message` or `Trace` component.

The package declares `vue` and `ai` as required peers. The Vite integration requires `vite`, an optional peer. The styled components need no Nuxt UI. They render the ui-sdk components and need the kit styles (see [the ui-sdk components](#the-ui-sdk-components)).

`RelativeTime` shows the full date in a ui-sdk tooltip, the `@vitehub/tooltip` item, once it mounts. Set `plain` to leave it out.

## Edit Markdown

`MarkdownEditor` from `@vite-hub/ui/markdown-editor` edits Markdown with [comark-ui's editor](https://comark-ui.onmax.me/guide/editor/), a bubble toolbar, a "/" menu, and a drag handle. The editor uses ui-sdk parts. Bind the Markdown with `v-model`, or pass `editor` with a Tiptap editor the app made, such as a Realtime room's. A document that the editor can't save unchanged opens read-only.

Pass `upload` to take pasted and dropped images, video, and audio, and to add Image to the "/" menu, which opens the file picker. Each file shows a placeholder with its percentage only on your screen, so a collaborative room never holds a half-uploaded file. A string is a route that returns `blob.handleUpload()`, and the store must be served (`blob.serve`) so the file has a URL:

```vue
<script setup lang="ts">
import { MarkdownEditor } from "@vite-hub/ui/markdown-editor";
import { ref } from "vue";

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

`upload` also takes a function, `(file, progress) => Promise<url>`, for any other storage; `blobUpload(route)` is the one a string uses. The default slot receives `{ editor }` for more menus. The entry isn't in the root barrel, so pages that only render Markdown don't load Tiptap. It needs these Tiptap packages: `@tiptap/core`, `@tiptap/pm`, `@tiptap/vue-3`, `@tiptap/starter-kit`, `@tiptap/extension-image`, `@tiptap/extension-list`, `@tiptap/extension-table`, `@tiptap/extension-drag-handle`, `@tiptap/extension-drag-handle-vue-3`, and `@floating-ui/dom`. The `@vitehub/markdown-editor` item adds them to the app. Start without `v-model` with `defaultValue`. A failed upload emits `error` with `{ error, file }`.

The menus run each item's `kind`, such as `{ kind: "heading", level: 2 }`, through the handlers that the editor provides. `createEditorHandlers()` returns them, and `mapEditorItems(editor, items)` turns editor items into dropdown entries with `active`, `disabled`, and `onSelect`, as Nuxt UI's `mapEditorItems()` does. Provide your own under `editorHandlersKey` to add kinds. The editor parts read them.

## Edit text in place

`InlineEdit` shows a value as the text around it, and a click edits it: no Edit button and no edit mode. Enter, blur, or an `autosave` pause saves; Escape puts the saved text back. Pass `save` to store the value: the field shows a spinner, keeps the draft and offers Retry when the save fails, and runs one save at a time with the last draft winning. `validate`, `required`, `multiline`, and `submitOnEnter` cover names, titles, and descriptions. `useInlineEdit()` has the same rules with no markup, for an editor that is not a text field; it is also in `@vite-hub/ui/headless`.

```vue
<template>
  <h1><InlineEdit v-model="page.title" :save="rename" label="Page title" required /></h1>
</template>
```

## Run an app in the browser

The workspace parts render a live app next to a docs page: a tutorial with the lesson in a column on the left, or a playground. `useWebContainer()` from [`@vite-hub/web-container/vue`](../web-container/README.md) runs the app in a WebContainer, and the parts render its state. The page that boots it must be cross-origin isolated, as the [WebContainer docs](https://vitehub.dev/docs/web-container/get-started#make-the-page-cross-origin-isolated) show.

`@vite-hub/ui/workspace` exports `WorkspaceShell` (with `layout: "side" | "guide-top" | "guide-side"`), `WorkspaceFileTree` (a `FileTree` with a dot on modified files), `WorkspaceEditor` (CodeMirror 6 with the Pierre colors of `FileView`), `WorkspaceTerminal` (xterm.js), `WorkspacePreview` (the preview in a browser frame: Back, Forward, Reload, the page address, a Desktop, Tablet, and Phone width switch, and Open in new tab), `WorkspaceBootStatus` (the boot checklist with live times), `BrowserSupportNotice`, `ConnectPanel`, `ConnectProviderRow`, and `useConnectStore()`, which connect the reader's accounts, and `Workspace` with `useWorkspace()` and `useWorkspaceDevice()`, a complete playground or lesson built from these parts. The bar parts are `WorkspaceBar` (the 44px bar), `WorkspaceExamples` (the examples menu, with group headings), `WorkspaceSidebar` (a panel over the workspace with Reset, Download, and Copy link at the bottom), and `WorkspaceStart` (the examples as cards on a first visit). See [Workspace bar](https://vitehub.dev/docs/ui/workspace-bar). The entry is not in the root barrel. CodeMirror and xterm load when the editor or the terminal mounts.

The code side has four parts for the slots of `WorkspaceShell`: `WorkspaceFileTree` takes the edited paths as `edited`, a list or a set, and draws a type icon per file and a dot per edited file. `WorkspaceEditorHead` shows the path as a breadcrumb and a wrap button. `WorkspaceEditor` takes `v-model:wrap`, which Alt+Z toggles, and emits `cursor`. `WorkspaceStatus` shows the cursor, the language from `workspaceLanguage(path)`, and the indentation.

`@vite-hub/ui/playground` has the share links and zips: `encodePlaygroundLink()`, `decodePlaygroundLink()`, `readPlaygroundHash()`, `playgroundUrl()`, `zipFiles()`, and `downloadZip()`.

A share link holds the files in its URL hash, so nothing is stored on a server. Only the changes from the template go into the link, deflated and in base64url. `@vite-hub/ui/playground` has no UI and runs in browsers and in Node, so a build can write links and starter zips too.

```ts
import { decodePlaygroundLink, encodePlaygroundLink, playgroundUrl, readPlaygroundHash } from "@vite-hub/ui/playground";

const kv = { id: "kv", files: { "server/api/hello.get.ts": "export default () => 'hello'\n" } };
const files = { ...kv.files, "server/api/hello.get.ts": "export default () => 'edited'\n" };
const code = await encodePlaygroundLink({ template: "kv", files }, kv.files);
const url = playgroundUrl("/playground", code); // "/playground#code=…"

// A malformed link, an unsafe path, or an unknown template gives undefined.
const state = await decodePlaygroundLink(readPlaygroundHash(location.hash) ?? "", [kv]);
```

A playground without templates, such as one Markdown file, leaves `template` out. Links longer than `playgroundLinkLimit` (16,000 characters) are cut by chat apps, so offer `downloadZip()` instead.

`Workspace` is the whole page part: a bar with the run state, an examples menu, Reset, and a More actions menu with Run locally, Download, and Copy link. Under it are the file tree, the editor, and the output of its runner. It marks edited files, asks before it replaces edits, and opens `#code=` links. `webContainer()` runs the files as an app with a Preview tab, a Terminal tab, and a Connect tab for `connect`. Desktops boot it on their own, tablets boot it on a tap, and phones get a card with Copy link and Download files. A browser without WebContainer support gets `BrowserSupportNotice`. `render()` runs the files through a function in the page, on every device. See [Workspace](https://vitehub.dev/docs/ui/workspace).

```vue
<script setup lang="ts">
import { webContainer, Workspace } from "@vite-hub/ui/workspace";
import { fetchSnapshot } from "@vite-hub/web-container";
import { defineConnect } from "@vite-hub/web-container/connect";

const connect = defineConnect({ github: true });
const files = {
  "package.json": JSON.stringify({ scripts: { dev: "vite --port 3000" }, devDependencies: { vite: "^8.0.0" } }),
  "index.html": "<h1>Hello</h1>",
};
const examples = [
  { id: "hello", label: "Hello", files, open: "index.html" },
  { id: "empty", label: "Empty", files: { ...files, "index.html": "" } },
];
const hello = () => fetchSnapshot(["/snapshots/hello.0.bin"]);
const runner = webContainer({ port: 3000, connect, snapshot: () => hello });
</script>

<template>
  <Workspace :examples :runner label="playground" name="my-app" :tabs="[{ value: 'messages', label: 'Messages' }]">
    <template #messages="{ files }">
      <pre>{{ files["index.html"] }}</pre>
    </template>
  </Workspace>
</template>
```

- Props: `examples` (one or more, each `{ id, label, files, description?, group?, open?, preview? }`), `runner`, `v-model:example` (the open example), `v-model:selected`, `steps` with `v-model:step` and `guide` (`"top"` or `"side"`) for a lesson, `tabs`, `share` (default `true`), `name` (the start of the zip name), `start` (show the examples as cards on a first visit without a share link), `label` (the lowercase name in the Open button and the cards, default `"workspace"`), `reset` (the files that Reset writes, from the current files and the example), and `v-model:open`. The examples menu groups the examples by `group`.
- Examples with the same `snapshot` loader and the same `package.json` switch in place. Another snapshot, or an edited `package.json`, boots a new run. One runner boots one WebContainer at a time.
- Slots: `#bar-lead` and `#bar-actions` add controls to the bar, `#files-footer` puts controls below the file tree, `#sidebar` fills the sidebar and moves Reset, Download, and Copy link to its bottom, `#guide` holds the text of a step, `#banner` shows under the bar, and each tab of `tabs` shows the slot with its `value`. These slots get `{ files, setFile, edited, example, show, showTab, guard, runner, run }`, and `useWorkspace()` gives the same values to a component in a slot. `#intro` and `#fallback` show around the card when the workspace does not show.
- `local` adds a Run locally action to More actions. Its dialog shows one command, `pnpm create vitehub@latest <dir> --from <url>`, with a switch for pnpm, npm, yarn, and bun that it remembers. Without edits, `<url>` is the page with `?example=`. With edits, it is the share link with `#code=`, which holds only the changes from the example. When the link is longer than 16,000 characters, the dialog asks for Download zip and shows the command with `./<name>.zip` instead.
- The share link keeps the key `template` for the example id, so older links open.
- While the start screen shows, the workspace starts no run and loads no snapshot. A pick of a card or a menu item starts the picked example and moves focus to the bar.
- `WorkspaceShell` has three layouts:
  - `side` (default): the code on the left and the output at the side, with a draggable line between them.
  - `guide-top`: the `#guide` pane over the code, with a draggable line between them, and the output at the side.
  - `guide-side`: the `#guide` pane on the left is up to 360px wide and takes at most half the available width. On the right, the output takes 40% at the top and the code sits under it.
- The `#bar` slot is 44px high. The `#editor-head` row and the output tab bar are 32px high, so their bottom lines align. The `#status` line is 24px high. The draggable lines also move with the arrow keys, Home, and End. Split sizes are kept in localStorage under `storageKey`. Hidden tab panels stay mounted and are `inert`.
- A shell narrower than 640px, such as on a phone, shows one pane at a time. Its tab bar spans the shell, with a tab for the guide, the files, and the code before the tabs of the output. The tab bar, the `#editor-head` row, and the buttons of the bar are 44px high there. `v-model:pane` holds the visible pane: `guide`, `files`, `code`, or `output`. `defaultPane` sets the first one. `Workspace` shows the code when the reader picks a file.
- `tabs` sets the tabs and their order, with a label and an optional `badge` each. For custom tabs, use `#tab-<value>` (for example, `#tab-status`). A slot named by the value alone still works if it is not a layout slot and does not start with `tab-`.
- The preview origin does not answer a `fetch()` from the page, so `WorkspacePreview` shows it only in an iframe. The page cannot read the address or the history of that cross-origin frame either, so pass `previewScript: workspacePreviewScript` to `useWebContainer()`. The script reports the address of each preview page, and Back and Forward work. Without it, the bar shows the path that it opened, and Back and Forward stay disabled. `webContainer()` passes it.
- `webContainer({ initialPreview: example => previews.get(example.id) })` can show a trusted Vue component while the original project starts. It receives `local: true` and can emit a `state` string. The first source edit switches to the ready server. Its page can read that string once with `await window.vitehubPreviewState`. Shared source edits always run in the container.
- The width switch of `WorkspacePreview` shows the page at 768 (Tablet) or 390 (Phone) CSS pixels in a `DeviceFrame`, scaled down to fit the pane. Desktop fills the pane. Use `v-model:device`, or let it keep the last width in localStorage.
- `BrowserSupportNotice` shows only when `supported` is `false`, and only on the client. Pass `workspace.support.value?.supported` and, when unsupported, its `reason` to distinguish missing page isolation from browser limitations. `description` replaces the text for a tutorial with what the reader of your page can do instead.
- The learn parts fill the `#guide` and `#bar` slots of a lesson. `WorkspaceGuide` shows the position and title of the step, your rendered Markdown in its default slot (it never parses Markdown), and Back and Next at the bottom of the pane. `WorkspaceSteps` is the steps menu with Previous and Next for the bar. Bind both with `v-model:step`. `WorkspaceTask` is the task box of a step. `WorkspaceFileLink` opens its `path` through the opener of `provideWorkspaceFileOpener({ show })` and emits `open`. `WorkspaceIssues` lists `{ message, line? }` issues, and the Issues tab of `render()` uses it. See [Workspace guide](https://vitehub.dev/docs/ui/workspace-guide).

The demo page in `test/browser/page` shows every part in the `guide-side` layout. `pnpm --filter @vite-hub/ui test:browser` boots it with a real WebContainer in headless Chromium. It needs a Playwright Chromium and network access to StackBlitz and the npm registry. Set `WORKSPACE_TEST_PORT` to change its port (default `4796`) and `WORKSPACE_SCREENSHOTS=<dir>` to save a screenshot of each state.

`pnpm --filter @vite-hub/ui test:workspace-parts` mounts the parts on a fake WebContainer in headless Chromium at 1280x760 and checks their sizes against the design. Each part is a file in `test/browser/workspace-parts/fixtures` and its checks are a file in `test/browser/workspace-parts/checks`. Set `WORKSPACE_PARTS_SCREENSHOTS=<dir>` to save a screenshot of each part.

## Render files in the page

`render(fn)` from `@vite-hub/ui/workspace` is a runner for code that renders in the browser, such as Markdown or YAML. It needs no WebContainer, so every device runs it.

```vue
<script setup lang="ts">
import { render, Workspace } from "@vite-hub/ui/workspace";
import { marked } from "marked";

const examples = [
  { id: "hello", label: "Hello", group: "Basics", files: { "content.md": "# Hello\n" } },
  { id: "list", label: "A list", group: "Basics", files: { "content.md": "- One\n- Two\n" } },
];
const runner = render(async files => ({ html: await marked.parse(files["content.md"] ?? "") }));
</script>

<template>
  <Workspace :examples :runner name="markdown" class="h-[70vh]" />
</template>
```

- Each edit renders 200 ms after the last key, and a render that ends after a newer one is dropped. The output keeps its scroll position.
- `fn(files)` returns `{ html, issues? }`. An issue is `{ message, line? }`. A thrown error shows as an issue in the Issues tab.
- `document(html, files)`, the second argument, wraps the HTML in the output page, with your stylesheets, body class, and theme. The default is a plain white page. The output runs scripts in a sandboxed frame with its own origin, so a shared link cannot reach your page.

## Nuxt

Add the package, ViteHub, the kit, and the runtime peers to an existing Nuxt application:

```bash
pnpm add vite-hub @vite-hub/ui @vite-hub/kit ai vue
```

Register `vite-hub/nuxt`:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
});
```

When the app installs `@vite-hub/kit`, `vite-hub/nuxt` loads the kit tokens (in the `theme` layer), the kit style family (in the `kit` layer), and `@vite-hub/ui/styles/core.css`, before the app's own `css`. With the `@nuxt/ui` module it loads the scoped family, `default.scoped.css`. A stylesheet that still imports these files keeps working.

Nuxt UI is optional. The parts render the ui-sdk components, so they need the kit styles also in an app with Nuxt UI. For that app, see [Nuxt UI apps](#nuxt-ui-apps).

`vite-hub/nuxt` auto-imports public components such as `Chat`, `Markdown`, and `TraceRun`. No separate Vue plugin registration is needed. Each component also loads its own stylesheet. Import `@vite-hub/ui/styles.css` yourself to have the chat and workspace styles in the first paint too.

If the app enables `@nuxt/icon`, `vite-hub/nuxt` adds the component icons to its client bundle and registers the `vitehub` collection for names such as `<Icon name="i-vitehub-kv" />`. Install `@iconify-json/lucide` if the app uses Lucide names through `@nuxt/icon`. The default ViteHub parts do not need that collection installed in the app.

`@vite-hub/ui/nuxt` is internal. `vite-hub/nuxt` and `@vite-hub/docs/nuxt` load it, and it can change in any release. Do not add it to Nuxt `modules`.

## Vue with Vite

Add the runtime peers and the kit style family to an existing Vue and Vite application:

```bash
pnpm add @vite-hub/ui @vite-hub/kit ai vue
pnpm add -D vite @vitejs/plugin-vue
```

Compose the Vite integrations:

```ts
// vite.config.ts
import vue from "@vitejs/plugin-vue";
import viteHubUI from "@vite-hub/ui/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue(), ...viteHubUI()],
});
```

Register the ViteHub UI Vue plugin:

```ts
// src/main.ts
import { createViteHubUI } from "@vite-hub/ui";
import { createApp } from "vue";
import App from "./App.vue";
import "./assets/main.css";

createApp(App).use(createViteHubUI()).mount("#app");
```

Load the kit style family before the package styles:

```css
/* src/assets/main.css */
@layer theme, base, kit, comark, components, utilities;
@import "@vite-hub/kit/styles/tokens.css";
@import "@vite-hub/kit/styles/default.css" layer(kit);
@import "@vite-hub/ui/styles.css";
```

For an app with Nuxt UI, see [Nuxt UI apps](#nuxt-ui-apps).

Unlike `vite-hub/nuxt`, the Vite integration does not auto-register ViteHub UI components. Import them from `@vite-hub/ui` in each component or use the application's component-registration convention.

## Motion

Controls get the same motion from what a person does with them, not from code of their own (see [docs/design/motion.md](../../docs/design/motion.md)). `createViteHubUI()` installs the motion layer in the browser, and the Nuxt module does it through the same plugin. By default (press mode `"buttons"`), only compact native buttons squash on a pointer press: a `button` or an `input` of type `button`, `submit`, or `reset`. The control must have no `role` or `role="button"`, be under 48px high, and be at most four times as wide as it is high. Links, tabs, radios, options, menu items, `summary`, checkboxes, wide buttons, and `[role=button]` on other elements stay still. At its settled pressed scale, the control shrinks by at most 6px along its longer side in untransformed layout. The spring can briefly squash farther. An icon-only control squashes its icon by 15% and keeps its background still. Space and Enter do not squash. A pressed switch still grows its knob on a pointer or key press instead of squashing the whole control. Non-transformable inline controls keep their layout and do not squash, and a pointer press near the edge of a control stays still if a squash would risk missing the click. Under `prefers-reduced-motion`, the press stays still.

- Opt any element into press squash with `data-motion-press`, or squash only its icon with `data-motion-press="icon"`. An opt-in does not pass down to children.
- Turn press squash off on an element or a subtree with `data-motion-press="none"`. An element's own `data-motion-press` beats `"none"` on an ancestor.
- Set the app press mode with `createViteHubUI({ motion: { press: "buttons" | "opt-in" | "all" } })`. `"buttons"` is the default, `"opt-in"` squashes only elements with `data-motion-press`, and `"all"` squashes every control role.
- Turn the whole layer off for one subtree with `data-motion="none"`, such as a canvas or an animated figure that draws its own motion.
- Turn the layer off for the app with `createViteHubUI({ motion: false })`.
- Without Vue, set the press mode with `setMotionPressMode("opt-in")` from `@vite-hub/ui/motion` before or after `installMotion()`.
- Without Vue, call it yourself. With no argument it covers the document. A surface on someone else's page, such as a bar in a shadow root, passes its host element and its shadow roots instead, so the page around it does not move:

```ts
import { installMotion } from "@vite-hub/ui/motion";

const host = document.createElement("div");
document.body.append(host);
const uninstall = installMotion(host.attachShadow({ mode: "open" }));
```

That brings every effect. A script with its own small bundle, such as a toolbar that you put on other pages, takes `installMotion` from `@vite-hub/ui/motion/core` and lists the effects it runs, so the others stay out of the bundle:

```ts
import { appearEffect, installMotion, pressEffect } from "@vite-hub/ui/motion/core";

const bar = document.createElement("div");
document.body.append(bar);
const uninstall = installMotion(bar.attachShadow({ mode: "open" }), { effects: [pressEffect, appearEffect] });
```

Four parts move with the helpers of the motion layer, for events that only the component knows:

- `MotionList` replaces `<TransitionGroup>`. Render keyed items in its slot: neighbors spring to their new place, a new item grows from `origin` (the row it duplicates) or from its slot, and a removed item folds away. It renders a `div` with `data-slot="motion-list"`. The `#render` slot renders a `ul` or an `ol`.
- `Progress` shows work that runs: `value` from 0 to 1 fills the bar with a head, `null` shows a wave while the total is not known, and `done` draws a dot into a check. It has `role="progressbar"` and `aria-valuenow`.
- `DropField` is a label around a file input. The dots behind its text lean toward a dragged file. A click and the keyboard open the file picker. It emits `select` with `{ files }`.
- `HoldToDelete` is a button that deletes when it is held. It emits `delete` (hide the item), shows Undo for `undoFor` ms (emits `undo`), and only then calls `commit`. Unmounting it during the Undo window commits. A click from a screen reader asks `confirm` first. `change` gets `{ status }` when its phase changes, and `error` gets `{ error }`.

```vue
<MotionList>
  <template #render="{ props, children }">
    <ul v-bind="props"><component :is="children" /></ul>
  </template>
  <li v-for="file in files" :key="file.id">{{ file.name }}</li>
</MotionList>
<Progress :value="upload.progress" :done="upload.done" label="Upload cover.png" />
<HoldToDelete :commit="() => removeFile(file.id)" @delete="hidden = true" @undo="hidden = false" />
```

Without Vue, `createMotionList`, `createProgress`, `createDropField`, and `createHoldToDelete` from `@vite-hub/ui/motion` do the same on any element.

### Labels, icons, counts, and rings

The layer also morphs what changes with state. When the label of a button changes, such as `:label="loading ? 'Publishing' : 'Publish'"`, its letters change one at a time and the button's width follows with a spring. When Vue draws another icon into the button's leading or trailing icon, such as the spinner of `loading`, the old icon blurs out and the spinner draws its stroke in. The app only changes the label and the icon. With `@nuxt/icon` in CSS mode an icon is a class, which the layer does not watch, so the icon changes at once there; use `SwapIcon` in the button's `leading` slot.

For everything else, use the component or the helper:

| Vue | Helper in `@vite-hub/ui/motion` | Use it for |
| --- | --- | --- |
| `<MorphText :text="copied ? 'Copied' : 'Copy link'" />` | `morphText(element, text)` | A label outside a button |
| `<SwapIcon :name="icon" enter="draw" v-slot="{ name }"><Icon :name="name" /></SwapIcon>` | `swapIcon(container, icon, { exit, enter })` | An icon that says what happened: `exit: "right"` for an arrow that leaves the way it points, `enter: "draw"` for a check or a spinner |
| `<RollNumber :value="count" />` | `rollNumber(element, value, format?)` | A count: only the changed digits roll, up when it grows, down when it shrinks |
| `<button v-ring="saved">` | `ring(element)` | A finished action, such as saved or copied: a ring in the border color grows once and fades. A button joined to others in a field group rings the whole group |

`CopyButton` uses all of them. Each helper can be called again in the middle of its motion and continues from where it is. The element keeps the final text for screen readers the whole time and holds plain text again at the end. Under reduced motion a label, an icon, or a digit crossfades in 150ms, and there is no ring. Inside `data-motion="none"` the change happens at once.

The entry also has the spring engine (`createSpring`, `springs.snappy`, `springs.soft`), reduced motion (`prefersReducedMotion`, `onReducedMotionChange`, `forceReducedMotion`), `setMotionSlowFactor(4)` to watch an effect at ¼×, and `defineMotionEffect` to add an effect for a role. The [host fixture](../../test/fixtures/nuxt-ui-host/) renders the roles in a Nuxt UI app. `pnpm --filter nuxt-ui-host test:motion` checks them in Chromium, and `MOTION_RECORD=<dir>` records each press at ¼×.

## The ui-sdk components

The styled parts render [ui-sdk](https://ui-sdk.dev) components for their buttons, icons, fields, dialogs, tabs, tooltips, and menus. The `@vite-hub/kit` style family styles them. The editor toolbar, the "/" menu, and the drag handle are in the editor entry, so other parts do not load Tiptap. Load the kit styles:

```css
/* src/assets/main.css */
@layer theme, base, kit, comark, components, utilities;
@import "@vite-hub/kit/styles/tokens.css";
@import "@vite-hub/kit/styles/default.css" layer(kit);
@import "@vite-hub/ui/styles.css";
```

- The parts draw the Lucide icons that they use. To draw other icon names, such as your own in `createViteHubUI({ icons })` pass a component that takes the icon name in its `name` prop. See [Icons](#icons).
- The buttons and fields keep the kit's `data-slot` (`button`, `input`), so a part's own name moves to `data-part`, for example `data-part="copy-button"`.
- A tooltip puts ui-sdk's `Tooltip` on the trigger. The content opens on hover and focus, above the trigger by default.
- The editor parts of `MarkdownEditor` are on ui-sdk too. The toolbar uses `Toolbar` and `Toggle`, which say the pressed state with `aria-pressed`. The "/" menu uses `TriggerMenu`, a listbox at the caret while focus stays in the editor. The drag handle uses Tiptap's drag handle. They load on first render.
- In the "/" menu, Escape closes the list until the trigger is typed again or Control+Space reopens it, and a disabled item can be highlighted but not chosen, as the listbox pattern asks.

The parts do not use components that the app registers, such as Nuxt UI's `UButton`.

### Icons

Pass your icon component to `createViteHubUI({ iconComponent })`. The parts give it the icon name in its `name` prop, such as `i-lucide-x`:

```ts fragment
import { createViteHubUI } from "@vite-hub/ui";
import MyIcon from "./MyIcon.vue";

app.use(createViteHubUI({ iconComponent: MyIcon }));
```

In Nuxt, the module uses `Icon` from `@nuxt/icon` when available. It draws its own MingCute icons and can draw the default Lucide icons without a provider.

### Nuxt UI apps

The parts do not render Nuxt UI components. In an app that also renders Nuxt UI, load the scoped kit family, `@vite-hub/kit/styles/default.scoped.css`, instead of `default.css`. It styles only the elements inside an element with the `ui-sdk` class, so the component styles of Nuxt UI stay as they are outside it:

```css
/* assets/css/main.css */
@layer theme, base, kit, comark, components, utilities;
@import "tailwindcss";
@import "@nuxt/ui";
@import "@vite-hub/kit/styles/tokens.css";
@import "@vite-hub/kit/styles/default.scoped.css" layer(kit);
@import "@vite-hub/ui/styles.css";
```

```vue
<template>
  <section class="ui-sdk">
    <Chat :messages="messages" />
  </section>
</template>
```

`tokens.css` is global, not scoped. It sets the shadcn/ui names and the `--ui-*` text, background, border, and status tokens on `:root`, so Nuxt UI's colors take the ViteHub values on the whole page. Only the component rules of the kit family stay inside the scope root.

Put no Nuxt UI component inside a scope root. A popup stays inside its root. See [Next to Nuxt UI](../kit/README.md#next-to-nuxt-ui) in the kit README for the rules of the scope root.

`pnpm --filter @vite-hub/ui test:ui-sdk` renders every part with the ui-sdk components and drives each one with the keyboard. It fails when a page loads `@nuxt/ui`. `pnpm --filter @vite-hub/ui test:editor` drives the editor parts with the keyboard and the pointer.

## Registry

The `@vitehub` registry in the shadcn-vue format is built from the same files as the npm package. Each item lives in `registry/<item>/`. `src/` re-exports the components from there, so `@vite-hub/ui` and `shadcn-vue add` ship the same `.vue` files.

`pnpm --filter @vite-hub/ui build:registry` writes the registry to `docs/public/r/`, which vitehub.dev serves at `https://vitehub.dev/r/{name}.json`. Git ignores that folder. The docs site writes it again each time `nuxi dev`, `nuxi build`, or `nuxi prepare` starts. `test/registry.test.ts` fails when the built files do not match the vendored shadcn-vue 2.9.0 schema.

The builder reads `registry/registry.json`. An item without `files` publishes every file in `registry/<item>/` to `components/vitehub/<item>/`. It derives the rest from the imports:

- `../<name>` becomes the registry dependency `@vitehub/<name>`. An item can depend only on `@vitehub` items, because a stock shadcn-vue item installs Reka UI.
- A bare import, static or dynamic, becomes an npm dependency. `@ui-sdk/*` is pinned to the exact version in `package.json`. Edit those two pins by hand: `pnpm add` rewrites them to `catalog:`, because the workspace sets `catalogMode: prefer`, and re-sorts the file. Every `@vite-hub/ui` import requires `>=0.19.1 <1.0.0` in all three frameworks, because the comment layer needs the mention helpers of 0.19.1 and a CLI keeps just one range when it installs several items together. When an item starts to use an export that a later release adds, raise `selfRange` in `registry/registry.ts` to that release. Inside this package `registrySourceStyles()` resolves those imports to `src/`.
- A relative import of a file in `src/` needs an entry in `companionFiles` in `registry/registry.ts`, which ships that file with the item. The `motion` item ships the motion engine this way, and every other item uses that copy. So `motion`, `copy-button`, and the other items built on it install without `@vite-hub/ui`. Import an engine file from `src/motion/` in those items, not `@vite-hub/ui/motion`.
- `registry.json` carries no file content. Each `<item>.json` does.
- `comark`, `@comark/*` and `markshape` use the peer ranges of the installed `comark-ui`, because npm stops with `ERESOLVE` when it picks a newer release.
- In the React and Svelte ports, `code-block` ships `src/internal/highlight-core.ts` through `portCompanionFiles` in `registry/registry.ts`, so it does not import `@vite-hub/ui`. Its `shiki` and `@shikijs/core` ranges come from `package.json`.

| Item | Type | What `shadcn-vue add` writes |
| --- | --- | --- |
| `base` | `registry:base` | The preset for `shadcn-vue init --preset https://vitehub.dev/r/base.json`: Lucide icons, the `@vitehub` registry, `theme`, and `core` |
| `theme` | `registry:theme` | The tokens from `@vite-hub/kit`, light and dark, into the app's CSS |
| `core` | `registry:file` | `vitehub.css` (ui-sdk's `web.css`, the `--ui-*` and `--vh-*` aliases), the live region helper, and one `@layer components` rule in the app's CSS |
| `status`, `copy-button`, `motion`, `sync-status`, `connection-status`, `progress`, `drop-field`, `hold-to-delete`, `inline-edit`, `avatar-stack`, `marker`, `relative-time`, `filter-search`, `device-frame`, `browser-frame`, `message`, `bubble`, `attachment`, `prompt-input`, `code-block`, `code-view`, `review-diff`, `file-tree`, `markdown`, `markdown-editor`, `editor-preview`, `comments`, `chat`, `chat-message`, `message-parts`, `tool-list`, `chat-session`, `trace`, `trace-run`, `agent-session`, `pull-request-view`, `ticket-view`, `activity-timeline`, `line-chart` | `registry:component` | The component and its CSS in `components/vitehub/<item>/` |
| `example-<item>` | `registry:block` | One page that uses the item |
| `chat-app` | `registry:block` | A chat page with a session list, `chat-session`, and `prompt-input` |

`AppShell` closes its mobile sidebar when `current` changes. When you pass a custom `link` component, set `current` from the committed route, not from the click. `SidebarProvider` handles Ctrl+B or Command+B when focus is inside the provider and outside an editable field.

An item component follows one contract: compound parts, `data-slot` on the root, `variant`, `size`, and `tone` as `data-<prop>`, boolean props as presence attributes, label props with English defaults, and icon slots with `@lucide/vue` defaults. Its CSS is in `@layer components`. The npm build replaces the CSS imports of the item files with an empty module and puts the item CSS in `styles.css`, because `core` imports ui-sdk's `web.css`, which styles `a`, `kbd`, and `button` and sets the same `--ui-*` names as Nuxt UI.

`core` also writes `:where([data-slot]) { box-sizing: border-box }` in `@layer components` into the app's CSS. That rule changes nothing, but it keeps the `components` layer after `base`. Without it, Tailwind 4 emits an empty `components` layer as the statement `@layer components;`, and when the app's CSS keeps an external `@import`, such as the Google Fonts line from `shadcn-vue init`, Vite's postcss-import (16.2.0 in Vite 8.4) moves that statement to the top. Then `components` is the first layer, and Tailwind's Preflight in `base` removes the padding and background of a button.

`node --test test/registry-install/install.mjs` (from the repository root) runs `build:registry` and serves `docs/public/r/` on a local port and makes four apps: Vite + Vue + Tailwind 4 from `init --preset`, Nuxt 5, Vite with stock shadcn-vue and Reka UI, and Nuxt 5 with Nuxt UI. It runs `shadcn-vue@2.9.0 add` for every item, installs `@vite-hub/ui`, `@vite-hub/comments`, and their required workspace dependencies from tarballs packed from this checkout, builds each app, and renders every example in Chromium. Build UI and its workspace dependencies first with `corepack pnpm exec vp run --cache -t @vite-hub/ui#build`. The check fails on a console error, a root without `data-slot`, a copy button that lost its padding or background to Preflight, or Reka UI in the item files of the first two apps. It needs the npm registry. `REGISTRY_APPS=vite-vue,nuxt` runs some apps, `REGISTRY_INSTALL_DIR` keeps them, and `REGISTRY_SCREENSHOTS` saves a screenshot of each.

### React and Svelte ports

The registry has one more output for each port: `https://vitehub.dev/r/react/{name}.json` for `shadcn` and `https://vitehub.dev/r/svelte/{name}.json` for `shadcn-svelte`. `build:registry` writes the three outputs. Vue stays the source: the Vue item fixes the DOM, the `data-*` attributes, the CSS, and the props.

A port of an item is the folder `registry/<item>/react/` or `registry/<item>/svelte/`. The builder adds the files at the root of `registry/<item>/` that are not `.vue` and import no Vue package, such as `types.ts` and the CSS, and it installs the port flat in `components/vitehub/<item>/`. So `../types.ts` in a port file becomes `./types.ts` in the app. An item is ported when it has that folder; no list names the ports. The example is `registry/example-<item>/<port>/<Name>Example.tsx` or `.svelte`, with the same name as the Vue example.

```bash
cd packages/ui/frameworks
corepack pnpm install --frozen-lockfile
corepack pnpm test button     # parity of one example, client and SSR
corepack pnpm test            # every ported example and the self-test
corepack pnpm test --shard 1/6  # one of the six parts that CI runs
corepack pnpm run typecheck   # tsc for React, svelte-check for Svelte
```

The parity check renders each example in Chromium with Vue and with each port, on load and after each keyboard step, and compares the DOM, the accessibility attributes, the focused element, and the computed style of each `data-slot` element. A difference that a framework forces goes in `frameworks/allowed-differences.json` with a reason; `example` names one item or a list of them. Only a run without `--shard` checks that an accepted difference without `example`, or with examples in several shards, still happens. `frameworks/steps/<example>.mjs` replaces the default steps, two Tab presses, with the keys of that example.

`frameworks/` is outside the pnpm workspace and has its own lockfile. As a workspace member, its React and Svelte packages changed the peers that pnpm resolves for other packages. The checks read the ports from `frameworks/.generated/`, in the layout that the CLI writes, so they check the code that installs.

`shadcn-svelte` has no registry namespaces. A Svelte item names its dependencies as relative URLs, and a project adds an item by its URL: `shadcn-svelte add https://vitehub.dev/r/svelte/button.json`. A React project adds `"@vitehub": "https://vitehub.dev/r/react/{name}.json"` to `registries` in `components.json`, then runs `shadcn add @vitehub/button`.

The code and diff ports (Code-block, Code-view, Review-diff, File-tree) use the `/core` entries above, so React and Svelte are not peers of `@vite-hub/ui`. Two things differ from Vue. In Svelte, `CodeBlockContent` cannot read its children, so `lineNumbers` numbers only the `CodeBlockLine` parts you render; `CodeBlockLine` takes one highlighted line in `tokens`. In every framework you can write `options` inline: the views compare them by content, call the latest `on*` option without rendering again, and File-tree keeps its model, with its open folders and search text. File-tree calls the latest function that answers an event or a question (`on*`, `canDrag`, `canDrop`, `canRename`, and `render` of the context menu and the header), and a new `sort` sorts the same tree again. A function that draws must stay stable: a new `render*` on a diff view renders the diff again, and a new `renderRowDecoration` on File-tree makes a new model, which closes the folders the viewer opened. In Svelte, keep large diff data in `$state.raw`.

## Verify the setup

Render a public component directly:

```vue
<script setup lang="ts">
import { Markdown } from "@vite-hub/ui";
</script>

<template>
  <Markdown value="**ViteHub UI is ready.**" />
</template>
```

The page displays **ViteHub UI is ready.** in bold. This confirms the public component import and Markdown renderer; it does not configure a model or chat endpoint.

## Boundaries and requirements

- Published builds require Node.js 24.15 or newer. The package is pre-1.0, so pin its version and review changes before upgrading.
- The components render state supplied by the application. They do not send messages, fetch Agent Invocations, choose routes, persist sessions, or authorize access to instruction and trace data.
- `PromptInput` submits only in the ready state after attachment conversion finishes. It preserves the draft while blocked; Stop and Retry remain separate actions. The default slot of `PromptInput` receives `canSubmit` and `preparing` for a custom submit button. The application owns draft recovery and clearing after a send; unmount the prompt when switching sessions with pending file reads.
- Primary chat and trace output supports Vue server rendering. Scrolling observers, clipboard actions, and attachment conversion use browser APIs and become interactive after hydration. Upload and persist raw files yourself when data URLs are not appropriate.
- The styled components depend on the ui-sdk components and the kit styles. `@vite-hub/ui/styles.css` adds ViteHub presentation but does not replace those styles.
- The package supplies accessible defaults for its message log, prompt, scroll controls, lists, and built-in actions. The application remains responsible for accessible names on custom controls and slots, meaningful status and error copy, focus behavior around application-owned navigation, and testing the completed interface.
- `FileTree` names its search input **Search files** by default. Pass `search-label` for a localized or context-specific accessible name.
- The headless entry point owns scrolling behavior, not appearance. Importing `@vite-hub/ui/headless` does not load the stylesheet or the ui-sdk components.

## Documentation

- [AI components overview and layer ownership](https://vitehub.dev/docs/ui/ai-components)
- [Installation and package defaults](https://vitehub.dev/docs/ui/installation)
- [Icons](https://vitehub.dev/docs/ui/installation#icons): in Nuxt the parts read their icon names from `appConfig.ui.icons` and `appConfig.viteHubUI.icons`, and `createViteHubUI({ iconComponent })` draws names that the parts do not draw
- [Chat and transport boundary](https://vitehub.dev/docs/ui/chat)
- [Prompt input](https://vitehub.dev/docs/ui/prompt-input) and [attachments](https://vitehub.dev/docs/ui/attachments)
- [Headless message scroller](https://vitehub.dev/docs/ui/message-scroller)
- [Comments](https://vitehub.dev/docs/ui/comments) has pins, threads and a side list built on [`@vite-hub/comments`](https://github.com/vite-hub/vitehub/tree/main/packages/comments). For a custom layout, put `CommentCardComposer` or `CommentThread` in a `CommentCard` and pass the pin or text rectangle as its anchor. Use the `mention-item` and `mention-empty` slots for directory-specific details. A failed search keeps a Retry button next to the message. Give the thread an `attachmentUrl` resolver to open pictures in the shared gallery. Hosts without Vue can import `placeCommentCard`, `commentPlaceholder`, `commentPasteText` and `commentImageCover` from `@vite-hub/ui/headless` for the same placement, prompts, paste handling and zoom crop.
- [Diff](https://vitehub.dev/docs/ui/diff) and [file-tree views](https://vitehub.dev/docs/ui/file-tree)

## Console views

The Agent Invocation list, view, inspector, timeline, and Capability inspector render ViteHub runtime records, so they live in the Console in `vite-hub`. Import `AgentInvocationList`, `AgentInvocation`, `AgentInvocationInspector`, and `AgentCapabilityInspector` from `vite-hub/console/ui`. Build an application-owned inspection page from the parts, such as `Trace` and `CodeBlock`, and from `ToolList`, which also documents Capability tool contracts. `ToolList` emits `select` with `{ tool }` when a viewer chooses one, and draws icons through its `icon` slot. The model maker and provider marks of the Console come from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT).
