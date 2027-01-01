---
title: Comments
seo.title: Comments UI components for Vue
description: "Figma-style comments for your own running app: pins, threads, a composer, a side list, and a side panel."
navigation.order: 34
navigation.group: Collaboration
icon: i-lucide-message-circle
---

`CommentLayer` adds Figma-style comments to a page. Press `C`, click a spot, write, and press `Enter`. A numbered pin with your avatar stays there, and the team replies in its thread.

The parts show state and call a transport. They do not store data or check access. The transport talks to the server:

- `createMemoryTransport()` from `vite-hub/comments/testing` is for tests and examples.
- `createRestTransport()` from `vite-hub/comments/client` connects to the [Comments API](/docs/comments/server-api#rest-transport) of the app.
- `createRpcTransport()` from `vite-hub/comments/rpc` connects to the [Comments operations](/docs/comments/operations/server-api#browser-transport) on a development server only.

The built-in live-site overlay uses a different thread and anchor format.

::example{name="CommentComposerExample" kit height=8}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

For Vue, React and Svelte, every registry item that uses `@vite-hub/ui` requires `>=0.19.1 <1.0.0`. Version 0.19.0 lacks the mention helpers that `comments` imports.

If your package manager waits before it installs a new release, such as with `minimumReleaseAge` in pnpm or `min-release-age` in npm, `add` stops with an error until a version in this range is old enough. Wait, or exempt the ViteHub packages in that setting.

::ui-registry{name="comments"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows, then add the client:

```bash
pnpm add @vite-hub/comments drizzle-orm@1.0.0-rc.6
```

`vite-hub/nuxt` auto-imports the parts. In Vue with Vite, import them from `vite-hub/ui`:

```ts
import { CommentLayer } from "vite-hub/ui";
```

## Usage

In an app with [Comments](/docs/comments) on, give the layer a subject. It reads and writes through the Comments API of the app, as the signed-in user, or as the guest that `saveCommentsGuest(name)` from `vite-hub/comments/client` saved in this browser:

```vue
<template>
  <CommentLayer :subject="{ kind: 'page', id: '/pricing' }" />
</template>
```

Pass a `client` for another transport, such as the memory transport of tests and examples:

```ts
import { createCommentsClient } from "vite-hub/comments/client";
import { createMemoryTransport } from "vite-hub/comments/testing";

const user = { id: "ana", name: "Ana Ruiz" };
const client = createCommentsClient({ transport: createMemoryTransport({ user }), user });
```

```vue
<template>
  <CommentLayer :client="client" :subject="{ kind: 'page', id: '/pricing' }" />
</template>
```

The layer loads the threads of the subject, draws a pin for each, and shows a toolbar with the comment and list buttons.

## How it works

- `C` or the toolbar button starts comment mode. The cursor becomes a speech bubble. If you can comment, you can type a whole-page comment right away. While the box has focus, `C` and `Shift+C` type letters.
- A click drops a numbered pin with your avatar and opens its composer with focus.
- `Enter` sends. `Shift+Enter` breaks the line.
- `Esc` in the empty whole-page box leaves comment mode and returns focus to the control you used. In an empty pin composer, it closes the composer.
- `Esc` or a click outside a composer with text shakes it, and keeps the focus and text. With reduced motion, the border flashes instead.
- `Esc` outside a composer leaves comment mode.
- Hover a pin to preview its thread. Click it to open the thread, reply, resolve, or reopen.
- Resolved threads have no pin until the Resolved filter is on.
- `?comment=<n>` in the URL opens thread `n` when the page loads. A thread on the whole page opens in the island.
- Type `@` to mention a person. The client's `users` call finds people. Names that start with your text come first, then names with a later word that starts with it. Accents and case do not count, so `@jose` finds José. Agents come first, then people who already wrote in the thread. You are never in the list.
- In the mention menu, arrow keys move, `Enter` or `Tab` picks, and `Esc` closes only the menu. `Shift+Enter` still breaks the line.
- When `@` and two or more letters find no one, the menu shows one line instead of a list: "No one by that name can be mentioned here.", or "Could not load people." when the lookup fails. The composer logs the error with `console.warn`. The line is not an option, so `Enter` and `Tab` do not pick it. After a space, the menu stays closed, because the text is then more likely a sentence.
- The box and the posted message show the chosen name in color. When two people in the list have the same name, the text gets the username instead. A mention of you has a background.
- Paste, drop, or pick files when the app gives an `upload` function. See [Attachments](#attachments).
- Select text, then press `C`: the comment is about that text.
- A pin drops when the pointer goes up without moving. A touch that scrolls drops nothing.
- In comment mode, `Enter` starts a comment on the focused element.
- Comments on the whole page live in the island at the top center of the screen. It shows the faces and the count of the open whole-page threads. Click the count to open a card with those threads and a box for a new one. In comment mode, the box moves to the bottom center of the screen, above the toolbar. Click a thread to open it in the card, and Back returns to the list. `Esc` or a click outside closes the card, unless the box has text. The island has no pin, and it hides with the comments.
- The trigger uses the shared press effect, and the card opens at once. Nothing moves when the page loads or with reduced motion. Set `--vh-comment-island-top` to move the count below a top bar and `--vh-comment-composer-bottom` to move the box above a bottom bar.
- A draft pin has no number. The server gives it one on send.
- A drag in comment mode draws an area, with its corners and size while the drag lasts. The comment is about that area.
- With `placement="margin"`, every thread is a card in a column on the right edge of the screen, level with its pin. Click a card or its pin to open the thread in that card and reply there. A new comment is written there too. On a screen narrower than 900px, threads open beside their pins.
- A thread opens in a small card: 340px wide, with a small corner that points at its pin, 14px text, tight rows, and Edit and Delete over the name's row. Set `size="md"` for the larger thread of a panel.
- The card opens under its pin and to the right. Near the right edge it opens to the left, and near the bottom it opens above the pin. The browser picks the side from the card's real size with [CSS anchor positioning](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_anchor_positioning). A browser without it guesses from a 360 by 420 px card.

An anchor stays on its element when the layout changes. When the element is gone, ambiguous, or no longer holds the quoted text, the thread is detached: it stays in the list without a pin. A pin also hides while a scroll container clips its element. See [Anchors](#anchors).

## Composition

```text
CommentLayer
├── CommentPin (one per thread, and one for the draft)
│   └── hover: CommentThread (preview)
│   └── open: CommentThread
│       ├── CommentReply (one per message)
│       └── CommentComposer (variant="reply")
├── CommentComposer (the new comment)
├── the island (comments on the whole page)
│   ├── the list of whole-page threads
│   ├── CommentThread (navigation="back")
│   └── CommentComposer (a comment on the whole page)
├── CommentToolbar
└── CommentList
    └── CommentFilters

CommentPanel
├── the list of threads, with Open and Resolved
├── CommentThread (navigation="back")
└── CommentComposer (a comment on the whole page)
```

Every part has a `data-slot`, as in shadcn/ui: `comment-layer`, `comment-pin`, `comment-thread`, `comment-reply`, `comment-composer`, `comment-selection-bar`, `comment-mention`, `comment-list`, `comment-filters`, `comment-toolbar`, `comment-panel`, and `comment-page-island`. The island has `data-state`: `none`, `count`, `compose`, or `open`. The default styles sit in the `components` layer of `vite-hub/ui/styles.css`, so utility classes override them.

## Build your own layout

`CommentLayer` renders the toolbar and the list. To place the parts yourself, use the default slot. It receives the `comments` state:

```vue
<template>
  <CommentLayer :client="client" :subject="subject">
    <template #default="{ comments }">
      <CommentToolbar :comments="comments" :people="people" page-composer-on-entry />
      <CommentList :comments="comments" />
    </template>
  </CommentLayer>
</template>
```

Without the layer, call `useComments()` from `vite-hub/ui/headless`. It needs no Nuxt UI. Pass the state it returns as the `comments` prop:

```ts fragment
import { useComments } from "vite-hub/ui/headless";

const comments = useComments({ subject: { kind: "page", id: "/pricing" } });
comments.pageThreads.value; // The threads of this page, after the filters.
comments.toggle(); // Comment mode.
comments.startDraft({ x: 120, y: 80 }); // Start a comment on a point.
comments.startDraft(element, { area, files: [screenshot] }); // Start one on an area, with a file in its box.
await comments.create({ body: "Looks good" }); // A comment on the whole page.
comments.people.value; // The people that the state knows, for mention names.
```

| Option | Description |
| --- | --- |
| `client` | The `CommentsClient`. Default: `createCommentsClient()`, the Comments API of this app. Its user is the one that the server signed in, else the guest that `saveCommentsGuest()` saved. |
| `subject` | What the threads are about. A value, ref, or getter. Required. |
| `user` | The signed-in user. Defaults to `client.user`. |
| `root` | Where to look up anchors. Defaults to the document. |
| `param` | The query parameter of the deep link. Default `"comment"`. |
| `hotkey` | The key of comment mode. Default `"c"`. `false` turns it off. |
| `ignore` | Elements anchors skip. Defaults to the comment UI. |
| `uiRoot` | The document or shadow root that holds the comment UI, where composers with text are found. Defaults to the document. |
| `subjectUrl` | The page URL of a subject, for thread links. Page subjects use their id as the path. Other subjects link to the current page unless you give it. |
| `autoStart` | Load threads and listen for keys on mount. Default `true`. When `false`, call `start()` yourself. |
| `can` | What the user may do in a thread. See [Permissions](#permissions). |
| `visibility` | `"all"` or `"hidden"`. Default `"all"`. Pass a ref to keep the reader's choice. See [Hide comments](#hide-comments). |
| `flashMs` | How long a comment just sent shows while comments are hidden. The time stops while the reader points at or focuses its pin. Default `2500`. |

## Hide comments

A reader can hide the comments on the page and still write them. Set `visibility` to `"hidden"`. Pins, areas, and highlights then show only:

- the open thread, such as one opened from the list,
- the comment being written,
- a comment or reply just sent, for `flashMs`. Like a toast, the time stops while the reader points at or focuses its pin. Then it pops out: it shrinks and fades in 130 ms, or goes at once under `prefers-reduced-motion`.

Writing or opening a comment never changes `visibility`. Pass a ref to keep the choice, such as one saved in `localStorage`:

```ts fragment
import { useComments } from "vite-hub/ui/headless";
import { ref, watch } from "vue";

const visibility = ref(localStorage.getItem("comments") === "hidden" ? "hidden" : "all");
watch(visibility, (value) => localStorage.setItem("comments", value));

const comments = useComments({ client, subject, visibility });
comments.shown.value; // The ids of the threads of this page that get a pin.
comments.leaving.value; // The ids that just stopped showing, for their pop-out.
comments.flash(id); // Show a thread for a moment. send(), create(), and reply() do it.
```

`CommentPanel` keeps its selected thread's page marks visible while comments are hidden, without opening a page popover. Returning to the list or unmounting the panel releases that exception. Custom panels can call `const release = comments.retainMark(id)` and invoke `release()` on close or thread change; active flashes keep their own timers.

`CommentLayer` follows the state: a pin that stops showing keeps its place for `commentLeaveMs` (130 ms) with `data-leaving="true"`. The ViteHub pill has an eye next to **Comments** for people who may comment, and keeps the choice in this browser.

To draw marks somewhere else, such as in a frame, use `createCommentVisibility()`. It has no framework, so a page can keep one and send its `only` list to the frame:

```ts fragment
import { createCommentVisibility } from "vite-hub/ui/headless";

const visibility = createCommentVisibility({ visibility: "hidden", flashMs: 2500 });
visibility.subscribe(() => frame.postMessage({ only: visibility.only, leaving: visibility.leaving }));
visibility.open(threadId); // The open thread shows. open(null) closes it.
visibility.flash(sent.id); // A comment just sent shows for flashMs.
visibility.hover(sent.id); // The time stops while the reader is on its pin. hover(null) when the reader leaves.
visibility.set("all"); // Every comment shows again.
visibility.stop(); // Clears the timers.
```

`only` lists the ids that still show while comments are hidden, and is empty while all show. `leaving` lists the ids that stopped showing in the last `commentLeaveMs`. Import `commentLeaveMs` from `vite-hub/ui/headless` to time a pop-out you draw yourself. `isShown(id)` answers for one id.

## Side panel

`CommentPanel` shows all comments of a page in one surface, like the side panel of a review tool. It lists threads with Open and Resolved filters. Click a thread to open it in the panel. Back returns to the list with focus on that thread. The box at the bottom comments on the whole page.

::example{name="CommentPanelExample" kit height=8}
::

Inside `CommentLayer`, the panel uses the layer's state. Put it in the layer's slot to replace the toolbar and list:

```vue
<template>
  <CommentLayer :client="client" :subject="subject">
    <aside class="fixed inset-y-0 right-0 w-80">
      <CommentPanel />
    </aside>
  </CommentLayer>
</template>
```

Without a layer, give it a `client` and `subject`, or a `comments` state.

- `variant="docked"` fills its container, such as a side column.
- `variant="floating"` is a card with a border and shadow. Place it with a class.
- `v-model:thread` opens a thread from your code. `v-model:status` keeps the filter.

The panel keeps its own open thread. A click outside does not close it, because the panel stays on screen.

With `inline`, a click on a row opens the thread in that row. The other rows stay in place, and Close shows the row again. Each list item has `data-thread-id`, also while its thread is open, so you can scroll to it. A thread that you resolve or reopen stays open in its row until you close it, or until you pick a filter it does not match. A thread that leaves the state, because it was deleted or your source filter hid it, closes. While its reply box has text, a click on another row, a source chip, or a filter it does not match shakes the box instead. `unnumbered` leaves out the number of each row.

To let a reader pick where comments come from, give `sources` a list of `{ id, label, icon }`. The panel shows one chip for each source after Open and Resolved, and `v-model:active-sources` holds the ids that are on. The panel does not know which thread belongs to a source, so filter the threads of the state you pass, and the counts with them:

::example{name="CommentPanelInlineExample" kit height=8}
::

```vue
<script setup lang="ts">
import { useComments } from "vite-hub/ui/headless";
import { computed, ref } from "vue";

const sources = [
  { id: "app", label: "App", icon: "i-lucide-message-square" },
  { id: "import", label: "Imported", icon: "i-lucide-download" },
];
const active = ref(["app", "import"]);
const state = useComments({ client, subject });
const threads = computed(() => state.threads.value.filter((thread) => active.value.includes(thread.messages[0]?.actor?.via ? "import" : "app")));
const comments = {
  ...state,
  threads,
  counts: computed(() => ({
    open: threads.value.filter((thread) => thread.status === "open").length,
    resolved: threads.value.filter((thread) => thread.status === "resolved").length,
  })),
};
</script>

<template>
  <CommentPanel v-model:active-sources="active" :comments :sources inline unnumbered />
</template>
```

Each row shows the number, author, start of the first message as plain text, and facts such as the reply count. The `preview` slot replaces the text, and the `row` slot replaces the whole row. Both get `{ thread, text }`, where `text` is the default row text. Render `text` for rows you don't change. To group threads under headings, give `group` a function that returns a thread's heading, or `undefined` for none. Threads without a heading come first, then each group in order of first appearance. The `group-header` slot gets `{ group, threads }`:

```vue
<template>
  <CommentPanel :group="(thread) => (thread.createdAt < publishedAt ? 'From earlier versions' : undefined)">
    <template #preview="{ thread, text }">
      <SuggestionPreview v-if="thread.metadata?.suggestion" :thread="thread" />
      <template v-else>{{ text }}</template>
    </template>
  </CommentPanel>
</template>
```

## Permissions

A thread shows Resolve, Reopen, Edit, Delete, and the reply box only to users who may use them. With a `client`, by default a signed-in user may reply to and resolve any thread, and edit and delete their own messages. Without a `client`, the parts show what the Comments API of the app allows for the page and each thread, and a guest never edits or deletes. A reader without a user gets no controls. Give `useComments()` a `can` function with your own rules, and every part follows them:

```ts fragment
const comments = useComments({
  client,
  subject,
  // `action` is "reply", "resolve", "edit", or "delete". `message` is set for "edit" and "delete".
  can: (action, { thread, message }) => {
    if (action === "resolve") return isManager.value || thread.author.id === me.value.id;
    if (action === "delete") return isManager.value || message?.author.id === me.value.id;
    return action === "reply" || message?.author.id === me.value.id;
  },
});
```

`CommentLayer`, `CommentPanel`, and `CommentThread` also take a `can` prop, which wins over the state. `readOnly` hides every built-in control. What you put in a slot such as `footer` or `actions` still shows, so check `readOnly` or `can` yourself before rendering actions there. Set `canComment` to `false` on `CommentLayer` to hide the new whole-page draft without changing what a reader can do in an existing thread.

> [!WARNING]
> These rules only hide controls. The server must still check each request.

## Mentions

A composer finds people from, in order:

1. The `users` prop.
2. The comments state of the nearest `CommentLayer`, `CommentPanel`, or `provideComments()`. It calls the client's `users`.
3. The `people` prop.

So inside a layer or panel, mentions work with no props. Pass `participants`, the ids of people in the conversation, to show them first. A thread passes its authors' ids.

A posted message shows `@Name` as a `comment-mention` chip for each id in `message.mentions`. The name comes from the part's `people` prop, or from people the comments state knows: the user, thread authors, and people that `users` found. The signed-in user's chip has `data-self="true"`. Code spans and code blocks keep `@` as text.

## Composer controls

Use `CommentComposer` in a panel or a floating card. A row puts the attach button, the field and the send button in tab order. Use `label`, `attach-label` and `submit-label` to name them, and `submit-title` for the send button tooltip. `maxlength` sets the native limit on the text field.

Pasting plain text sends a new comment or reply immediately, including a comment on the whole page. The text replaces the current selection. Pasting a link or image leaves the draft open so you can add context. When you edit a posted comment, paste never saves the edit.

If a panel keeps a draft while closed, set `bubble-escape` and handle Escape on the panel. The mention menu still takes Escape first. Set `:guard="false"` when the panel also handles outside clicks.

## Attachments

A composer takes files from paste, drop, and the file button. It sends them as `File` objects in `submit`: `{ body, mentions, files }`. It does not upload them.

- `attachments: false` turns the file button off. An edit never has files.
- `accept` limits the file types, such as `image/*`.
- A new comment needs text unless you set `allowEmpty`. A reply can send files without text.
- `preview-image` receives the thumbnail element and file name to open a picture in your own viewer. It turns the editor below off.
- With `edit-images`, a click on a picture opens an overlay of about 90% of the screen: the picture with a floating pill to draw on it (marker, pen, arrow, text, colours, undo), and the same comment text with a Send button. On a phone the text sits under the picture. Escape, the close button, or a click outside keeps the text and the drawing, which is saved onto the picture as a new file in `files`. Cancel drops the drawing of that visit. Remove picture is inside the overlay. Only the Vue components have `edit-images`. Without `edit-images`, a picture opens full size and keeps its round Remove button.
- `v-model:files` lets the parent clear the files after a send.
- In the box, the pictures sit in one stack beside the text, with their count. Hover, focus, or a tap fans them out above the box, where each one opens full size and has a round Remove button, or opens the picture editor with `edit-images`. A new picture comes out of the text for a paste, the box for a drop, and the attach button for a pick. Other files show their name.

`CommentThread` passes the files to `onReply` as the third argument. `CommentLayer` and `CommentPanel` accept an `upload` function that stores the files and returns their keys, such as Blob keys. They send the keys as the message `attachments`, even when the client has an outbox, so a comment with files waits for `upload` before its draft closes.

If the server accepts raw file uploads, set `queue-files` on the layer or panel with a client [outbox](/docs/comments/offline). The outbox saves the files with the comment and the transport uploads them when it sends. An `upload` callback takes precedence if both are set. The outbox alone does not enable file controls.

Transports accept attachment keys by default, including `createRestTransport()` and `createRpcTransport()`. A transport that cannot can set `supportsAttachments: false`. The layer and panel then disable file controls, even with `upload`.

```vue
<script setup lang="ts">
async function upload(files: File[]): Promise<string[]> {
  const form = new FormData();
  for (const file of files) form.append("file", file);
  return await $fetch<string[]>("/api/uploads", { method: "POST", body: form });
}
</script>

<template>
  <CommentPanel :upload="upload" :attachment-url="(key) => `/api/uploads/${key}`" accept="image/*" />
</template>
```

`attachmentUrl` turns a key into a URL. With it, the images of a message show as a mosaic, and other files show as link chips. One image keeps its shape, up to 10rem tall. Two split the width, three put the first beside the other two, and four or more show four tiles, the last with how many more. A tile opens its picture full size, from where it is, and the arrow keys step through every picture of the message. Without it, the message shows file names. An attachment counts as an image when its name has an image extension, such as `.png`, or no extension. When the key does not tell, return the media type with the URL:

```ts
// The files that `upload` stored, by key
const uploads = new Map<string, File>();

const attachmentUrl = (key: string) => ({ url: `/api/files/${key}`, name: uploads.get(key)?.name, type: uploads.get(key)?.type });
```

## Waiting and refused comments

With the [outbox](/docs/comments/offline) of `createCommentsClient()`, a new comment or reply shows at once, before the server has it. Send closes the layer's draft and empties the panel's box right away, so the next comment can start while the first one is saved and sent. If saving fails, the comment shows as refused and keeps its text for Retry. Until the server answers, the thread has `data-pending="true"`, or `data-failed="true"` when the server refused it, and so does each message that waits. A waiting thread has no number yet, so its title is "Comment".

The parts draw no words for it. The `status` slot renders below each waiting message, with what the reader can do:

```vue
<template>
  <CommentLayer :client="client" :subject="{ kind: 'page', id: '/pricing' }">
    <template #status="{ delivery, retry, dismiss }">
      <p v-if="delivery.status === 'failed'">
        {{ delivery.error?.why }}
        <button v-if="retry" @click="retry()">Retry</button>
        <button v-if="dismiss" @click="dismiss()">Discard</button>
      </p>
      <p v-else class="text-muted">Waiting to send</p>
    </template>
  </CommentLayer>
</template>
```

In read-only threads and previews, the slot receives the delivery state but no actions. In a writable thread, `retry` and `edit` require edit permission and `dismiss` requires delete permission for that message.

`comments.outbox` holds the same in code: `queued` and `failures` (computed lists of entries), `delivery(threadId, messageId?)`, and `retry`, `dismiss`, and `edit`.

## Slots

| Part | Slot | Scope | Where it renders |
| --- | --- | --- | --- |
| `CommentThread` | `actions` | `{ thread }` | In the header, before Resolve. |
| `CommentThread` | `anchor` | `{ thread }` | Instead of the selected-text quote. |
| `CommentThread` | `after` | `{ thread }` | Below the messages, above the reply box. |
| `CommentReply` | `body` | `{ message }` | Instead of the Markdown body. |
| `CommentReply` | `attachments` | `{ message }` | Instead of the default attachments. |
| `CommentReply` | `footer` | `{ message }` | Below the text and attachments, such as actions on the message. Hidden while editing and in previews. |
| `CommentReply` | `status` | `{ message, delivery, retry, dismiss, edit }` | Below a message that waits in the outbox. Nothing renders without it. |
| `CommentComposer` | `actions` | | After the send button. |
| `CommentComposer` | `extra` | | Above the text field, such as a suggested-change field. |
| `CommentComposer` | `mention-item` | `{ person, active }` | Each person of the mention menu. |
| `CommentComposer` | `mention-empty` | `{ query, failed }` | The line of the mention menu when it has no one to show. |
| `CommentLayer` | `status` | `{ message, delivery, retry, dismiss, edit }` | Passed on to each thread and hover card. |
| `CommentLayer` | `actions` | `{ thread }` | Passed on to each thread that opens from its pin. |
| `CommentPanel`, `CommentList` | `row`, `preview` | `{ thread, text }` | One list row, or its text. `text` is the default row text. |
| `CommentPanel` | `group-header` | `{ group, threads }` | A row group heading. See `group`. |
| `CommentPanel` | `list-actions` | | At the end of the list's top row, beside Open and Resolved. |

`CommentThread` passes `body`, `attachments`, `footer`, `status`, `extra`, `mention-item`, and `mention-empty` to its messages and reply box. `CommentPanel` passes every slot to its thread, and `extra`, `mention-item`, and `mention-empty` to its page box.

::example{name="CommentThreadSlotsExample" kit height=8}
::

## Themes

The parts use Nuxt UI tokens, such as `--ui-bg`, `--ui-text`, `--ui-border`, and `--ui-primary`. Each element reads them where it renders, so a class on the surface or any element around it themes only that surface. You do not need to set the `--vh-ui-*` tokens too. For a dark panel on a light page, add Nuxt UI's `dark` class:

```vue
<template>
  <aside class="dark">
    <CommentPanel />
  </aside>
</template>
```

Or set the tokens on your own class:

```css
.review-surface {
  --ui-bg: #18181b;
  --ui-bg-elevated: #27272a;
  --ui-text: #e4e4e7;
  --ui-text-highlighted: #fff;
  --ui-border: #3f3f46;
}
```

`--vh-comment-mention-bg` and `--vh-comment-mention-self-bg` set the backgrounds of mentions.

The buttons read their icons from the app's icon config: Nuxt UI's `appConfig.ui.icons` for names such as `check` and `close`, and `appConfig.viteHubUI.icons` for `edit`, `delete`, `reopen`, and the toolbar. See [Icons](/docs/ui/installation#icons) for every name.

A saved area is a thin grey line, a tint of the text color, so a page with many areas stays calm. `--vh-ui-comment-mark` sets the color of the area that you draw. It defaults to the focus blue (`--vh-focus`), else the ViteHub blue, so it shows on a dark page and on a white image in it. The pins and areas take their look from [`comment-marks.css`](#comment-marks-without-vue), so `--vh-ui-comment-pin-size` and the other tokens there change them too.

## Comment marks without Vue

`@vite-hub/ui/comment-marks.css` draws the pins, the areas, and the text highlights of comments with plain CSS. `styles.css` includes it, so `CommentLayer` needs nothing more. A page or a frame without Vue loads it on its own and sets data attributes. It works in the page and in a shadow root. Import it from `@vite-hub/ui`, because `?raw` reads the file itself and `vite-hub` has no copy of it:

```ts
import marks from "@vite-hub/ui/comment-marks.css?raw";

const host = document.createElement("page-comments");
const root = host.attachShadow({ mode: "open" });
root.innerHTML = `<style>${marks}</style>`;
// The highlights draw on the page's own text, so the page needs the file too.
document.head.append(Object.assign(document.createElement("style"), { textContent: marks }));
```

| Element | Attributes | Look |
| --- | --- | --- |
| `data-slot="comment-mark-pin"` | `data-shape="point"` or `"round"`, `data-active="true"`, `data-status="resolved"` | A 28px pin. A point is a drop whose small bottom-left corner is the spot. A round pin is for an area or an image. An `<img>` child fills it. |
| `data-slot="comment-mark-area"` | `data-active="true"`, `data-status="resolved"`, `data-draft="true"` | A 1px grey line, 22% of the ink, with no fill. Active is a firmer grey line (45%), resolved is dashed and grey, and a draft is 2px comment blue with a fill. |
| `data-slot="comment-mark-handle"` | `data-corner="top-left"`, `"top-right"`, `"bottom-left"`, or `"bottom-right"` | A round handle on a corner of its area. |
| A pin or an area | `data-leaving="true"` | With CSS alone, it fades in 130ms (`commentLeaveMs`) or hides at once under reduced motion. If the motion layer is installed, the leave effect plays the exit on a copy. Remove the original after `commentLeaveMs`. |

Place a pin with `left` and `top`, and an area with `left`, `top`, `width`, and `height`. Highlight commented text with the CSS Custom Highlight API and these names:

```ts fragment
CSS.highlights.set("vh-comment", new Highlight(...openRanges));
CSS.highlights.set("vh-comment-resolved", new Highlight(...resolvedRanges));
CSS.highlights.set("vh-comment-active", new Highlight(activeRange));
CSS.highlights.set("vh-comment-draft", new Highlight(draftRange));
```

The marks use the ViteHub theme tokens when the page has them, else the theme's own values. Add the `dark` class or `data-theme="dark"` to the root or the shadow host for dark mode. Set `--vh-ui-comment-mark`, `--vh-ui-comment-pin`, `--vh-ui-comment-pin-text`, `--vh-ui-comment-surface`, `--vh-ui-comment-muted`, `--vh-ui-comment-ink` (the text color that highlights and saved areas tint), or `--vh-ui-comment-pin-size` to change one. Inside a scaled layer, set `--vh-comment-zoom` to the inverse of its scale, so the marks keep their size on screen.

## Sizes

`CommentThread` and `CommentComposer` take `size`. The default, `md`, fits a side panel. `sm` fits a small card that floats over the page:

- The thread text is 14px on a 1.5 line, and the rows are tighter.
- The name and the time of a message share a baseline.
- With a mouse, Edit and Delete show over the end of the name's row on hover, so the text uses the full width of the card. A touch screen keeps them in their own column.
- The reply box is shorter and its buttons are 28px. It is a soft filled field with no divider above it, and it shows its edge only while it has the focus, without the 3px halo.
- In `CommentLayer`, the card is 340px wide, its corner nearest the pin is small, and its messages fill the card before they scroll.

A thread passes its size on to its messages, its reply box, and its edit box. For a one-line box for a new comment, use `layout="row"` with `size="sm"`.

::example{name="CommentThreadSizeExample" kit height=8}
::

```vue
<template>
  <CommentThread :thread :user size="sm" />
  <CommentComposer layout="row" size="sm" :attachments="false" />
</template>
```

`data-size` is on `comment-thread`, `comment-reply`, and `comment-composer`, so a stylesheet can change one size only.

## Selected text

`CommentSelectionBar` is the bar that shows over selected text, as in Drop and the ViteHub pill. It has a Comment button, and a Suggest button with `suggest`. Your page places it, listens for `C` and `E`, and starts the comment. A press on the bar keeps the selection on the page.

```vue
<template>
  <div v-if="selection" class="fixed -translate-x-1/2 -translate-y-full" :style="{ left: `${selection.x}px`, top: `${selection.y - 8}px` }">
    <CommentSelectionBar suggest @comment="commentOnSelection()" @suggest="commentOnSelection(true)" />
  </div>
</template>
```

## Anchors

An anchor says where a comment sits. `createAnchor()` makes one from an element, a point, a selection, or `"page"`. `resolveAnchor()` finds it again.

The selector uses the first of `data-comment-id`, `id`, and `data-testid` that matches exactly one element. Else it is a short path from the nearest stable ancestor. Offsets are in thousandths of the element box, so pins follow their element on resize. Add `data-comment-id` to an element that must keep its comments when the markup changes.

Read more in the [`@vite-hub/comments` README](https://github.com/vite-hub/vitehub/tree/main/packages/comments).

## Accessibility

- A pin is a button. Its label has the number, author, and start of the comment, such as "Comment 3 by Ana Ruiz: Make this bigger", and says when the thread is resolved. `aria-expanded` shows if its thread is open.
- An open thread is a `dialog` named "Comment 3". Opening it moves focus into it. Closing it returns focus to its pin, unless the reader moved focus elsewhere.
- The composer has a label. Its box is a `combobox`. While the mention menu is open, the box has `aria-expanded="true"`, `aria-controls`, and `aria-activedescendant`. The menu is a `listbox`. A menu with no one to show is a `status` with one line and no options, so the box keeps `aria-expanded="false"`.
- In `CommentPanel`, threads are buttons in a list. Back moves focus to the thread that was open. With `inline`, each row has `aria-expanded="false"`, and closing a thread moves focus to its row, to the row that took its place when it no longer belongs to the list, or to the checked filter when the list is empty. The Open and Resolved filters have `aria-pressed`. Each source chip is a button with `aria-pressed`, in a group named "Sources".
- Deleting the first message asks first, because it deletes the thread.
- The toolbar is a `toolbar`. The comment button has `aria-pressed` and `aria-keyshortcuts="C"`.
- The bar over selected text is a `group` named "Selected text". Its buttons have `aria-keyshortcuts`, `C` for Comment and `E` for Suggest.
- Under `prefers-reduced-motion` the composer does not shake. Its border flashes. A pin that stops showing fades without shrinking.
- A pin that stops showing is `inert` during its pop-out.

## API Reference

### CommentLayer

The page overlay. Renders a `div` with `data-slot="comment-layer"`. Give it a `client` and `subject`, or a `comments` state.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `client` | `CommentsClient` | | The client. Without it and without `comments`, the layer uses `createCommentsClient()`, the Comments API of this app. |
| `subject` | `CommentSubject` | | What the threads are about. Needed without `comments`. |
| `user` | `CommentUser` | | The signed-in user. Defaults to the client's user. |
| `comments` | `CommentsState` | | A state from `useComments()`, instead of `client` and `subject`. |
| `people` | `AvatarStackPerson[]` | `[]` | People on the page, shown in the toolbar's [Avatar Stack](/docs/ui/avatar-stack). |
| `hotkey` | `string \| false` | `"c"` | The key of comment mode. |
| `readOnly` | `boolean` | `false` | Hide reply, edit, delete, and status controls. |
| `canComment` | `boolean` | `true` | Allow a new whole-page draft without affecting permissions on existing threads. |
| `subjectUrl` | `(subject: CommentSubject) => string \| undefined` | | The page URL of a subject, for links of non-page threads. |
| `can` | `(action, { thread, message }) => boolean` | | What the user may do in a thread. Defaults to the state's `can`. See [Permissions](#permissions). |
| `navigate` | `(href: string) => void` | | Opens the page of a listed thread. Defaults to `location.assign`. |
| `upload` | `(files: File[]) => Promise<string[]>` | | Stores files and returns their keys. Takes precedence over `queueFiles`. |
| `queueFiles` | `boolean` | `false` | With an outbox, saves raw files with the comment for later upload. Set only if the server accepts file uploads. |
| `accept` | `string` | | File types the boxes take, such as `image/*`. |
| `attachmentUrl` | `(key: string) => string \| { url, name?, type? } \| undefined` | | The URL of a key, optionally with file name and media type. Images show as thumbnails, other files as links. |
| `placement` | `"pin" \| "margin"` | `"pin"` | Where threads open: beside their pins, or in cards on the right edge of the screen, level with their pins. `"margin"` works as `"pin"` below 900px. |
| `size` | `"sm" \| "md"` | `"sm"` | The size of the thread cards and of the box for a new comment. `"sm"` is the small card: 14px text, tight rows, and Edit and Delete over the name's row. `"md"` is the size of a thread in a panel. |

### CommentPin

Renders a `button` with `data-slot="comment-pin"`, with the author's avatar and the thread number.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `number` | `number` | | The thread number. A draft has none. |
| `author` | `CommentUser` | | Whose avatar shows. |
| `excerpt` | `string` | | The start of the comment, used in the label. |
| `status` | `"open" \| "resolved"` | `"open"` | A resolved pin is gray. |
| `active` | `boolean` | `false` | The thread of this pin is open. |
| `draft` | `boolean` | `false` | The comment is not sent yet. |

#### Events

| Event | Description |
| --- | --- |
| `select` | The pin was clicked. |
| `hover` | The pointer or the focus came to the pin. |
| `leave` | The pointer or the focus left the pin. |

### CommentSelectionBar

The bar over selected text. Renders a `div` with `data-slot="comment-selection-bar"`. Each button has `data-slot="comment-selection-bar-action"` and `data-action="comment"` or `data-action="suggest"`. The package component shows each hint and key in a ui-sdk tooltip. The registry item and standalone overlay use a native `title`. The `comment-icon` and `suggest-icon` slots replace the icons.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `suggest` | `boolean` | `false` | Show the Suggest button. |
| `side` | `"top" \| "bottom"` | `"top"` | The side of the text that the bar is on. The bar grows from that side. |

#### Events

| Event | Description |
| --- | --- |
| `comment` | Comment was clicked. |
| `suggest` | Suggest was clicked. |

### CommentThread

The thread of one pin, as a card. With `preview`, it is the read-only hover card. Renders a `section` with `data-slot="comment-thread"`.

Handlers may return a promise, and the thread waits for it. The reply box clears only after `onReply` succeeds. On failure, the text stays and the error shows. While a reply is sending, the box cannot send again.

The reply draft is the thread's own until you bind it. Use `v-model:reply`, `v-model:mentions`, and `v-model:files` when your app writes or clears the draft. Clear the models in `onReply` to empty the box before the send finishes. The thread still clears the box after success, but only if the draft did not change while it was sending. Without a model, `defaultReply`, `defaultMentions`, and `defaultFiles` set the first draft.

```vue
<script setup lang="ts">
import type { CommentThread as Thread } from "vite-hub/comments/client";

const { thread } = defineProps<{ thread: Thread }>();
const draft = ref("");
const mentions = ref<string[]>([]);
const files = ref<File[]>([]);

async function reply(body: string, ids: string[], list: File[]) {
  draft.value = "";
  mentions.value = [];
  files.value = [];
  await sendReply(thread.id, body, ids, list);
}
</script>

<template>
  <CommentThread v-model:reply="draft" v-model:mentions="mentions" v-model:files="files" :thread :on-reply="reply" />
</template>
```

`sendReply` is your app's own send function.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `thread` | `CommentThread` | Required | The thread. |
| `user` | `CommentUser` | | The signed-in user, who can edit and delete their messages. |
| `preview` | `boolean` | `false` | A read-only card with the comment and the reply count. |
| `readOnly` | `boolean` | `false` | Show the full thread without reply, edit, delete, or status controls. |
| `can` | `(action, { thread, message }) => boolean` | | What the signed-in user may do: `reply`, `resolve`, `edit`, or `delete`. Defaults to the state's `can`, else [the default rules](#permissions). |
| `busy` | `boolean` | `false` | Show a reply as sending, on top of the thread's own tracking. |
| `error` | `string` | | An error to show, on top of handler errors. |
| `detached` | `boolean` | `false` | The thread's spot is no longer on the page. |
| `people` | `CommentUser[]` | `[]` | People messages may mention, besides thread authors. Their mentions show as chips. |
| `users` | `(query: string) => Promise<CommentUser[]>` | | Finds people for `@mentions`. Defaults to the comments state. |
| `attachments` | `boolean` | `true` | The reply box takes files. |
| `accept` | `string` | | File types the reply box takes. |
| `attachmentUrl` | `(key: string) => string \| { url, name?, type? } \| undefined` | | The URL of a key, optionally with file name and media type. Images show as thumbnails, other files as links. |
| `navigation` | `"close" \| "back"` | `"close"` | `"back"` shows Back at the start of the header instead of Close. Both emit `close`. |
| `dismissible` | `boolean` | `true` | A click outside the thread closes it. Turn it off in a panel. |
| `size` | `"sm" \| "md"` | `"md"` | `sm` is a compact thread for a small floating card. See [Sizes](#sizes). |
| `reply` | `string` | | The text of the reply box. Use `v-model:reply`. Without it, the thread keeps its own draft. |
| `defaultReply` | `string` | `""` | The first text of the reply box when `reply` is not bound. |
| `mentions` | `string[]` | | The ids of the people mentioned in the reply box. Use `v-model:mentions`. |
| `defaultMentions` | `string[]` | `[]` | The first mentions when `mentions` is not bound. |
| `files` | `File[]` | | The files of the reply box. Use `v-model:files`. |
| `defaultFiles` | `File[]` | `[]` | The first files when `files` is not bound. |
| `onReply` | `(body: string, mentions: string[], files: File[]) => void \| Promise<unknown>` | | Sends a reply. |
| `onEdit` | `(messageId: string, body: string, mentions: string[]) => void \| Promise<unknown>` | | Saves an edited message. |
| `onDelete` | `(messageId: string) => void \| Promise<unknown>` | | Deletes a message. Deleting the first message deletes the thread, after a confirmation. |
| `onCopyLink` | `() => void \| Promise<void>` | | Adds Copy link at the start of More actions. |
| `menu` | `CommentThreadMenuItem[]` | | Adds app actions in order after Copy link. Each item has a `label`, an optional `icon`, and an `onSelect` handler. |
| `onDeleteThread` | `() => void \| Promise<void>` | | Adds Delete thread last if the user can delete the first message. Runs only after confirmation. |
| `onResolve` | `() => void \| Promise<unknown>` | | Resolve was pressed. |
| `onReopen` | `() => void \| Promise<unknown>` | | Reopen was pressed. |

#### Events

| Event | Description |
| --- | --- |
| `close` | Close or Back was pressed, or the reader clicked outside. |
| `update:reply` | The text of the reply box changed. |
| `update:mentions` | The mentions of the reply box changed. |
| `update:files` | The files of the reply box changed. |

The component ref exposes `close()`. Call it when a parent dialog or panel wants to close the thread. Like the header button, it checks for unsent replies and edits before it emits `close`.

#### Slots

| Slot | Scope | Description |
| --- | --- | --- |
| `actions` | `{ thread }` | More header buttons, before Resolve. |
| `anchor` | `{ thread }` | What the thread is about. Replaces the selected-text quote. |
| `after` | `{ thread }` | Below the messages, above the reply box. |
| `body`, `attachments`, `footer` | `{ message }` | Passed on to each `CommentReply`. |
| `status` | `{ message, delivery, retry, dismiss, edit }` | Passed on to each `CommentReply`. |
| `extra`, `mention-item`, `mention-empty` | | Passed on to the reply box. |

### CommentReply

One message of a thread. The first message is the comment, the rest are replies. Its author can edit and delete it. Renders a `div` with `data-slot="comment-reply"`. Its time is a [Relative Time](/docs/ui/relative-time), as is the time of each row in a list. The body is [Markdown](/docs/ui/markdown), with a `comment-mention` chip for each person in `message.mentions`. The edit box closes after `onEdit` succeeds. On failure, it stays open with the text and error.

Edit and Delete show when you give their handlers. An unchanged edit keeps its mention ids, even when a name is unknown. For changed text, pass mentioned people in `people` so the composer can check which names remain.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `message` | `CommentMessage` | Required | The message. |
| `user` | `CommentUser` | | The signed-in user, whose mention chip has `data-self="true"`. Defaults to the state's user. |
| `editable` | `boolean` | `false` | Show Edit when `onEdit` is given. |
| `deletable` | `boolean` | | Show Delete when `onDelete` is given. Defaults to `editable`. |
| `compact` | `boolean` | `false` | Clamp the body to three lines, without actions. |
| `confirmDelete` | `boolean` | `false` | Confirm before Delete. Threads set it on the first message. |
| `size` | `"sm" \| "md"` | `"md"` | `sm` sets 14px text and shows Edit and Delete over the end of the name's row. Threads pass on their size. |
| `people` | `CommentUser[]` | `[]` | People the message may mention, so edits keep their mentions and the body shows chips. |
| `users` | `(query: string) => Promise<CommentUser[]>` | | Finds people for `@mentions` while editing. |
| `attachmentUrl` | `(key: string) => string \| { url, name?, type? } \| undefined` | | The URL of a key, optionally with file name and media type. Images show as thumbnails, other files as links. |
| `onEdit` | `(messageId: string, body: string, mentions: string[]) => void \| Promise<unknown>` | | Saves the edit. |
| `onDelete` | `(messageId: string) => void \| Promise<unknown>` | | Deletes the message. |

#### Slots

| Slot | Scope | Description |
| --- | --- | --- |
| `body` | `{ message }` | Replaces the Markdown body. |
| `attachments` | `{ message }` | Replaces the default attachment list. |
| `footer` | `{ message }` | Below the text and attachments, such as actions on the message. Hidden while editing and in `compact`. |
| `status` | `{ message, delivery, retry, dismiss, edit }` | Below the message while it waits in the outbox. `delivery` has `status` (`pending` or `failed`) and `error`. |
| `mention-item` | `{ person, active }` | Passed on to the edit box. |
| `mention-empty` | `{ query, failed }` | Passed on to the edit box. |

### CommentCard

Put a `CommentCardComposer` or `CommentThread` in the default slot. The card opens beside a pin or below selected text. If there is no room beside a pin, the card tries below it. If there is no room below, it tries above. The small corner points to the anchor. Wrap the card in a Vue `Transition` to animate a thread as it closes.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `kind` | `"composer" \| "thread"` | Required | A 288 px composer or a 340 px thread. |
| `anchor` | `CommentCardAnchor` | | Pass a viewport `rect` and set `attach` to `"pin"` or `"text"`. Set `rail: { left, width }` to dock the card. Omit the anchor to let the parent place it. |
| `inset` | `CommentCardInset` | | Set `top`, `right`, `bottom` or `left` to keep space at that edge of the viewport. Each omitted edge reserves 8 px. Tall cards scroll within the available height. |
| `label` | `string` | | The accessible name. Defaults to “New comment” or “Comment thread”. |

#### Events

| Event | Description |
| --- | --- |
| `close` | The user pressed Escape and the content did not handle it. |

### CommentCardComposer

The compact box for a new comment. By default it starts without focus. Pasting plain text sends the draft up to the field limit. Pasting a link or a file leaves the draft open. If a send fails, call `fail(reason, text)` on the component to show the error and restore the text if the field is empty.

It forwards the slots of `CommentComposer`. By default the parent handles outside clicks. The parent clears the draft after a send.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `context` | `PlaceholderContext` | | Select the prompt with `pin`, `quote` or `area`. Without a context, use the pin prompt. A file count or `suggesting: true` makes the note optional. |
| `modelValue` | `string` | | The text. Use `v-model`. |
| `files` | `File[]` | | The attached files. Use `v-model:files`. |
| `editImages` | `boolean` | `false` | Open a picture in the drawing overlay, with Remove inside it. |
| `mentions` | `string[]` | | The selected user IDs. Use `v-model:mentions`. |
| `user` | `CommentUser` | | Who writes. They are not in the mention menu. |
| `people` | `CommentUser[]` | | People the draft may mention. |
| `users` | `(query: string) => Promise<CommentUser[]>` | | Looks up people for the mention menu. |
| `accept` | `string` | | File types to take, like a file input's `accept`. |
| `attachments` | `boolean` | | Allow file picking, pasting and dropping. When omitted, inherits `CommentComposer`'s default (`true`). |
| `autofocus` | `boolean` | `false` | Focus the text field when the composer mounts. |
| `guard` | `boolean` | `false` | Let `CommentComposer` handle outside clicks. |
| `size` | `"sm"` or `"md"` | `"sm"` | Size of the composer controls. |
| `busy` | `boolean` | `false` | A send is running. The draft cannot send again. |
| `error` | `string` | | Why the last send failed. |
| `defaultValue` | `string` | `""` | Initial text without `v-model`. |
| `defaultFiles` | `File[]` | `[]` | Initial files without `v-model:files`. |
| `defaultMentions` | `string[]` | `[]` | Initial user IDs without `v-model:mentions`. |

#### Events

| Event | Description |
| --- | --- |
| `update:modelValue` | Text changed. Gets the text. |
| `update:mentions` | Mentions changed. Gets their IDs. |
| `update:files` | Files changed. Gets the files. |
| `submit` | The draft is ready to send. Gets `{ body, mentions, files }`. |
| `cancel` | The user closed the draft with Escape. |

For a custom layout, import `placeCommentCard` and `commentPlaceholder` from `vite-hub/ui/headless`. They return the card position and the prompt for the same anchor and context. Apply the returned `maxHeight` as the card's height limit.

### CommentComposer

The box for a new comment, a reply, or an edit. It wraps [Prompt Input](/docs/ui/prompt-input). With `layout="row"` it is one row under a divider: attach, the text, and send. The reply box of a thread and the box at the bottom of a panel use it. When the text of a row box wraps, the text takes the full width and attach and send move to a row under it. The box goes back to one row when the text fits beside the buttons again.

Renders a `div` with `data-slot="comment-composer"`, `data-layout`, `data-size`, and `data-frame`. It has `data-multiline` while the text of a row box wraps, `data-shake` while it shakes, `data-dirty` while it has text or files, and `data-dragging` while files are dragged over it.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `modelValue` | `string` | `""` | The text. Use `v-model`. |
| `initialMentionNames` | `Record<string, string>` | | Maps each mentioned user ID to the name saved with the message when an edit starts. |
| `mentions` | `string[]` | `[]` | The ids of the people mentioned. Use `v-model:mentions`. |
| `files` | `File[]` | | The attached files. Use `v-model:files` to clear them after a send. Without it, the box keeps its own list. |
| `user` | `CommentUser` | | Who writes. They are not in the mention menu. |
| `variant` | `"comment" \| "reply" \| "edit"` | `"comment"` | Sets the label and placeholder. |
| `placeholder` | `string` | | Defaults to the variant placeholder. |
| `label` | `string` | | Accessible name of the text field. |
| `maxlength` | `number` | | Native text field limit. |
| `attachLabel` | `string` | | Accessible name of the file picker. Defaults to “Add attachment”. |
| `submitLabel` | `string` | | Accessible name of the send button. |
| `submitTitle` | `string` | | Tooltip for the send button. |
| `previewImage` | `(image: HTMLImageElement, name: string) => void` | | Opens the picture in the parent's viewer. |
| `editImages` | `boolean` | `false` | Open a picture in the drawing overlay, with Remove inside it. Ignored when `previewImage` is set. |
| `bubbleEscape` | `boolean` | `false` | Leave Escape to the parent when the mention menu is closed. |
| `busy` | `boolean` | `false` | A send is running. The box keeps its text and cannot send again. |
| `error` | `string` | | Why the last send failed. |
| `autofocus` | `boolean` | `true` | Focus the box when it appears. |
| `guard` | `boolean` | `true` | A click outside closes an empty box and shakes a box with text. Turn it off when the parent decides. |
| `people` | `CommentUser[]` | `[]` | People the text may mention. A mention is sent only while its `@name` is in the text, so deleting the name drops it. |
| `participants` | `string[]` | `[]` | Ids of people in the conversation, shown first in the mention menu. |
| `users` | `(query: string) => Promise<CommentUser[]>` | | Finds people for `@mentions`. Defaults to the comments state, else `people`. See [Mentions](#mentions). |
| `attachments` | `boolean` | `true` | Take files from paste, drop, and the file button. Edits never take files. |
| `accept` | `string` | | File types to take, like a file input's `accept`. |
| `allowEmpty` | `boolean` | | Send files without text. Defaults to on for a reply and off for a new comment. |
| `layout` | `"box" \| "row"` | `"box"` | `box` is a bordered field. `row` is one line that shows its edge only while it has the focus, for a box inside a card. |
| `size` | `"sm" \| "md"` | `"md"` | `sm` is a shorter field with smaller buttons, and its focus edge has no halo. See [Sizes](#sizes). |
| `frame` | `"field" \| "none"` | `"field"` | `none` is for a box whose parent is its frame, such as a bubble: the field shows no edge on focus, so the parent shows the focus. The box for a new comment on `CommentLayer` uses it. |

#### Events

| Event | Description |
| --- | --- |
| `update:modelValue` | Text changed. Gets the text. |
| `update:mentions` | Mentions changed. Gets their ids. |
| `update:files` | Files changed. Gets the files. |
| `submit` | `Enter` was pressed with text, or with files when allowed. Gets `{ body, mentions, files }`. |
| `cancel` | `Esc` in an empty box, or a click outside it. |

#### Slots

| Slot | Scope | Description |
| --- | --- | --- |
| `extra` | | Above the text field, such as a suggested-change field. |
| `mention-item` | `{ person, active }` | One person of the mention menu. `active` is true for the person the arrow keys are on. |
| `mention-empty` | `{ query, failed }` | The line of the mention menu when it has no one to show. `query` is the text after `@`. `failed` is true when the lookup failed. |

The component exposes `focus()` and `shake()`.

### CommentPanel

The thread list, one thread, and a page box in one surface. Renders a `section` with `data-slot="comment-panel"`, `data-variant`, and `data-view` (`list` or `thread`). Give it a `client` and `subject`, a `comments` state, or put it inside `CommentLayer`.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `comments` | `CommentsState` | | A state from `useComments()`. Defaults to the state of the nearest `CommentLayer` or `provideComments()`. |
| `client` | `CommentsClient` | | The client, for a panel without a layer. Use with `subject`. |
| `subject` | `CommentSubject` | | What the threads are about, with `client`. |
| `user` | `CommentUser` | | The signed-in user, with `client`. Defaults to the client's user. |
| `variant` | `"docked" \| "floating"` | `"docked"` | `docked` fills its container. `floating` is a card with border and shadow. |
| `thread` | `string \| null` | | The open thread id. Use `v-model:thread`. Without it, the panel keeps its own. |
| `status` | `"open" \| "resolved"` | | Which threads the list shows. Use `v-model:status`. Defaults to `"open"`. |
| `title` | `string` | `"Comments"` | The heading of the list. |
| `heading` | `boolean` | `true` | Show `title` above the list. Set `false` when the frame around the panel already names it. `title` still labels the list for screen readers. |
| `composer` | `boolean` | `true` | Show the page box under the list. Set `false` when the page has another way to comment on the whole page. |
| `readOnly` | `boolean` | `false` | Hide the page box and all reply, edit, delete, and status controls. |
| `can` | `(action, { thread, message }) => boolean` | | What the user may do in a thread. Defaults to the state's `can`. |
| `upload` | `(files: File[]) => Promise<string[]>` | | Stores files and returns their keys. Takes precedence over `queueFiles`. |
| `queueFiles` | `boolean` | `false` | With an outbox, saves raw files with the comment for later upload. Set only if the server accepts file uploads. |
| `accept` | `string` | | File types the boxes take. |
| `attachmentUrl` | `(key: string) => string \| { url, name?, type? } \| undefined` | | The URL of a key, optionally with file name and media type. Images show as thumbnails, other files as links. |
| `allowEmpty` | `boolean` | `false` | Allow a new page comment with files and no text. |
| `people` | `CommentUser[]` | `[]` | People messages may mention, besides the people the state knows. |
| `group` | `(thread: CommentThread) => string \| undefined` | | The group heading of a row. Rows without a group come first. |
| `inline` | `boolean` | `false` | A click on a row opens its thread in that row, and the list stays. `data-view` stays `list`. |
| `unnumbered` | `boolean` | `false` | Leave out the number of each row. |
| `sources` | `{ id: string, label: string, icon?: string \| Component }[]` | | Chips in the list's top row, one for each place comments come from. `icon` is an icon name or a component. |
| `activeSources` | `string[]` | | The ids of the sources that are on. Use `v-model:active-sources`. Without it, the panel keeps its own. |
| `defaultActiveSources` | `string[]` | | The ids that are on at the start, when the panel keeps its own. Defaults to all. |

#### Events

| Event | Description |
| --- | --- |
| `update:thread` | A thread opened, or Back was pressed. Gets the id or `null`. |
| `update:status` | Open or Resolved was pressed. Gets the status. |
| `update:activeSources` | A source chip was pressed. Gets the ids that are on, in the order of `sources`. |
| `select` | A listed thread was clicked. Gets the thread. |

#### Slots

Every slot of [CommentThread](#commentthread). `extra`, `mention-item`, and `mention-empty` also go to the page box.

| Slot | Scope | Description |
| --- | --- | --- |
| `row` | `{ thread, text }` | Replaces the number, avatar, text, and facts of one row. |
| `preview` | `{ thread, text }` | The text of one row. Render `text` to keep the default. |
| `group-header` | `{ group, threads }` | A row group heading. Replaces the text `group` returned. |
| `list-actions` | | Buttons at the end of the list's top row, such as Close. |

### CommentTrigger

Use this control in a review toolbar or as a link to a page with comments on. The default bubble uses [MingCute](https://github.com/Richard9394/MingCute) `chat-1-line` and `chat-1-fill` (Apache-2.0). The default slot replaces the label. The `icon` and `count` slots replace the bubble and the open count. Pass an accessible name with `aria-label` when the action has a different name. A list toggle uses `aria-expanded`.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `active` | `boolean` | | Pass the mode state to make this a toggle. The bubble fills when active. |
| `count` | `number` | | Show how many comments are open. |
| `unseen` | `number` | | Show new comments outside comment mode. |
| `iconOnly` | `boolean` | `false` | Hide the label and keep the accessible name. |
| `href` | `string` | | Open this URL as a link. Without a URL the control is a button. |

### CommentToolbar

The comment, "Comment on page", and list buttons, and the people on the page. Set `page-composer-on-entry` if your layer already offers a whole-page composer on mode entry. Its default slot adds your tools after them, such as an Edit link. The `mode-icon`, `list-icon`, and `page-icon` slots replace the icons. Renders a `div` with `data-slot="comment-toolbar"`.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `comments` | `CommentsState` | | The state from `useComments()`. Defaults to the layer's state. |
| `pageComposerOnEntry` | `boolean` | `false` | The layer opens the page composer when comment mode starts, so the toolbar omits the separate "Comment on page" button. |
| `people` | `AvatarStackPerson[]` | `[]` | The people on the page. |

### CommentList

The side list of threads. Renders a `section` with `data-slot="comment-list"`. It lists threads of this page or every page, with the filters. Each row links to the thread's page with `?comment=<n>`.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `comments` | `CommentsState` | | The state from `useComments()`. Defaults to the layer's state. |
| `navigate` | `(href: string) => void` | | Opens the page of a thread on another page. Defaults to `location.assign`. |

#### Events

| Event | Description |
| --- | --- |
| `select` | A row was clicked. Gets `{ thread }`. |

#### Slots

| Slot | Scope | Description |
| --- | --- | --- |
| `row` | `{ thread, text }` | Replaces the number, avatar, text, and facts of one row. |
| `preview` | `{ thread, text }` | The text of one row. Render `text` to keep the default. |

### CommentFilters

Open, Resolved, and Mine toggles. Renders a `div` with `data-slot="comment-filters"`. The filters apply to the pins and the list.

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `comments` | `CommentsState` | | The state from `useComments()`. Defaults to the layer's state. |

## Related

- [Avatar Stack](/docs/ui/avatar-stack) shows who is on the page.
- [Prompt Input](/docs/ui/prompt-input) is the composer's box.
- [Attachment](/docs/ui/attachment) shows the files of a message.
- [Markdown](/docs/ui/markdown) renders the messages.
- [Relative Time](/docs/ui/relative-time) shows when each comment was written.
