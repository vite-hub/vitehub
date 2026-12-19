---
title: Write components in Markdown
description: Let people and Agents edit the same heading, links, lists and quotes in a CMS draft. Render those blocks in Vue or Svelte.
navigation.title: Markdown components
navigation.order: 9
icon: i-lucide-component
---

Use a Comark fence to choose the component and its settings. Write the words inside it as ordinary Markdown. A person can select **New** in the Console. An Agent can change the same word in the file.

```md [posts/routes.md]
---
title: Trail guide
authors:
  - Ada
---

::field-note{tone="quiet" :speaker="frontmatter.authors.0"}
## **New** routes

Read [the map](/map).

- [Walk](/walk)
- [Ride](/ride)

> Leave before *noon*.
::
```

The note reads its speaker from the first author. Change the name once in the document fields. Keep the expression on the fence. If your renderer already resolves shorter paths such as `:speaker="authors.0"`, keep that spelling in the file and in the component defaults.

## Choose what goes on the fence

Put words a person can select and edit in the Markdown body. A heading can become the title. A list can become the stops on a route. The map link stays with its sentence. If the entire card links somewhere, give that destination a setting such as `href: m.optional(m.pipe(m.string(), m.url()))`.

Use a boolean, a number, a fixed choice or a string with a format. For repeating sections, add an `m.array()` fragment and show a nested block in the template. The editor keeps the source. The page derives slots when it renders.

## Add a block to the insert menu

Start with the [Content store](/docs/content/get-started). Install `comark`, `comark-blocks` and [markshape](https://markshape.wordswithagents.com). If you already use Comark UI 0.18 or later, you can import `defineBlocks` from `comark-ui/blocks` and skip the separate `comark-blocks` install.

```sh
pnpm add comark comark-blocks markshape
```

Define the note once. One markshape schema names its settings and the Markdown it holds: a prop or a fragment is required unless you wrap it in `m.optional`, and `m.richText()` allows any other Markdown. Give the collection `notes.componentInfo` for the insert menu and Agents. Give the parser `notes.plugin` to fill the slots when the page renders.

Keep your app's `authorize` policy if it already covers both editors. This example gives Console members their [Content permissions](/docs/content/configure#access). Give the writer **Edit** on Content. For the [Content Agent Capability](/docs/content/agent-capability#access-and-approval), sign in as an Auth user with the [CMS role](/docs/cms/access) `editor`.

```ts [server/content.ts]
import { defineBlocks } from 'comark-blocks'
import * as m from 'markshape'
import { cmsContentAuthorize } from 'vite-hub/cms/access'
import { authorizeConsoleContent, defineContent } from 'vite-hub/content'
import { documents } from 'vite-hub/content/collections'
import { z } from 'zod'

const notes = defineBlocks({
  'field-note': {
    label: 'Field note',
    description: 'Start with a heading. Add links as a list.',
    template: '## **New** routes\n\n- [Walk](/walk)\n- [Ride](/ride)',
    schema: m.block('field-note', {
      props: {
        tone: m.optional(m.picklist(['quiet', 'bright']), 'quiet'),
        speaker: m.optional(m.bound()),
      },
      fragments: { headline: m.heading(), body: m.richText() },
    }),
    props: { speaker: { default: 'frontmatter.authors.0' } },
  },
})

export default defineContent({
  authorize: context => context.actor ? cmsContentAuthorize(context) : authorizeConsoleContent(context),
  markdown: { plugins: [notes.plugin] },
  collections: {
    posts: documents({
      path: 'posts/**/*.md',
      url: '/posts/:id',
      fields: { title: z.string(), authors: z.array(z.string()) },
      components: notes.componentInfo,
    }),
  },
})
```

In **Console → Content**, create `routes` in `posts`. Fill in the title and first author from the example. Copy the Markdown from `::field-note` through the closing `::` from a text editor. Paste with Ctrl+V or ⌘V. Shift+Ctrl+V or Shift+⌘V keeps the literal text. Save and reopen the draft. Check that **New** is bold and that the map link still works.

To insert a new note, type `/field` on an empty line, select **Field note** and press Enter. The defaults go on the new fence. Type a heading in the body. The line above the block names it and shows its settings. Click them to change the tone. A field marked **reference** edits the reference itself. Use the block menu to move the note.

For a [shared Markdown link definition](/docs/content/console#the-body-round-trips) such as `[trail]: /walk`, switch to **Source** to keep the definition. Inline links and prop references such as `:speaker` stay editable in **Rich**.

## Render the same body in Vue and Svelte

The parser moves the first heading's children to the `headline` slot. The default slot keeps the paragraph, list and quote in order. The editor keeps the heading as Markdown. An explicit `#headline` slot can also supply the title. Use only one of the two forms.

Serve this public post at `/posts/routes`. In your server loader, call `await readPost('routes')` after publication or in a [draft preview](/docs/content/preview). For private posts, [check access](/docs/content/server-api#access) before you read the collection.

Pass the result as the `page` prop to either view below. Both renderers read `frontmatter.authors.0` from `page.data.authors[0]`. Keep the fields with the parsed nodes so the footer shows **Ada**.

```ts [server/read-post.ts]
import content from './content'

export async function readPost(id: string) {
  const post = await content.collection('posts').get(id)
  if (!post?.nodes) return null
  return { id: post.id, nodes: post.nodes, data: post.data }
}

export type Post = Awaited<ReturnType<typeof readPost>>
```

### Vue

```vue [FieldNote.vue]
<script setup lang="ts">
defineProps<{ speaker?: string, tone?: string }>()
</script>

<template>
  <aside :data-tone="tone">
    <h2><slot name="headline" /></h2>
    <slot />
    <footer v-if="speaker">{{ speaker }}</footer>
  </aside>
</template>
```

Register the component under its tag in [Markdown](/docs/content/configure#render-markdown-with-comark-ui). Mark the body with [`contentField()`](/docs/content/server-api#field-addresses) so the page tools can find the draft.

```vue [Post.vue]
<script setup lang="ts">
import { contentField } from 'vite-hub/content/client'
import { Markdown } from 'vite-hub/ui'
import FieldNote from './FieldNote.vue'
import type { Post } from './server/read-post'

defineProps<{ page: Post }>()
</script>

<template>
  <article v-if="page" v-bind="contentField('posts', page.id, 'body')">
    <Markdown :value="page" :components="{ 'field-note': FieldNote }" />
  </article>
</template>
```

### Svelte

Install `@comark/svelte` and use the same tag with `MarkdownDocument`.

```svelte [FieldNote.svelte]
<script lang="ts">
  import type { Snippet } from 'svelte'
  let { headline, speaker, tone, children }: {
    headline?: Snippet
    speaker?: string
    tone?: string
    children?: Snippet
  } = $props()
</script>

<aside data-tone={tone}>
  <h2>{@render headline?.()}</h2>
  {@render children?.()}
  {#if speaker}<footer>{speaker}</footer>{/if}
</aside>
```

```svelte [Post.svelte]
<script lang="ts">
  import { MarkdownDocument } from '@comark/svelte'
  import { contentField } from 'vite-hub/content/client'
  import FieldNote from './FieldNote.svelte'
  import type { Post } from './server/read-post'

  let { page }: { page: Post } = $props()
</script>

{#if page}
  <article {...contentField('posts', page.id, 'body')}>
    <MarkdownDocument value={page} components={{ 'field-note': FieldNote }} />
  </article>
{/if}
```

This Svelte view uses your site's styles. For Comark typography, import `comark-ui/typeset.css` and add `class="comark-typeset"` to `MarkdownDocument`.

## Read links and check the block

For a menu or a card, add a `setup({ links })` method to the definition. `links.map(link => link.href)` gives `/walk` and `/ride`. The map link stays in its sentence. Each part has plain `text`, rich `children` and the original `node`. For data alone, call `readBlock(node)` from `comark-blocks` on the original element. It also returns `paragraphs`, `quotes`, and `lists` with `items`. It skips headings inside nested components.

In `setup({ slot, lists })`, use `slot` with a direct child. It moves the contents of that child. To render a list of links as actions, use `slot('actions', lists[0])` when the list exists and put the slot inside a `<ul>` in your component. A link inside a list item is available for reading, but it is not a direct child. If you need a single paragraph to appear in `paragraphs`, parse with `autoUnwrap: false`. Otherwise Comark can place its rich text directly in `children`.

To check the rule before rendering, run `await parseMarkdown(body, { plugins: [notes.plugin] })` with `parseMarkdown` from `comark`. Without a heading or an explicit slot, `meta.issues` names the block and tells the author to add a heading. This diagnostic does not block publication. Content validates the collection fields.

## Edit the draft from an Agent

Inspect the collection with `vitehub content schema posts --json`. A Content Agent with draft access can call `content_list_collections` to see the same templates, child blocks, slot rules, prop formats and defaults. To start a new note in your own editor, call `await notes.create('field-note')`. It returns the Markdown fence with its defaults and template.

1. Read `posts/routes` with `content_get_document` using collection `posts`, id `routes` and ref `draft`. Keep the returned digest.
2. Change `[Walk](/walk)` to `[Explore on foot](/walk)`. Keep all fields, bindings and unknown blocks.
3. Call `content_save_draft` with the collection, id, complete `data` and `body`, and the digest as `ifDigest`. If the digest changed, read the new draft and apply the edit again. If a [live session](/docs/content/editing-together#the-live-lease) holds the lease, wait for the editors to finish.
4. Read the draft again. Check the new label, the same URL and the original speaker reference. Read `published` to confirm that visitors still see the previous text. A post that has never been published returns `CONTENT_NOT_FOUND` for this ref.

## What changes for each reader

- [Live editing](/docs/content/editing-together#live-editing) shares the draft and cursors between editors. With one editor at a time, wait for the lease to end.
- [Preview](/docs/content/preview) shows the draft to an authorized reviewer. With [Comments](/docs/comments), review a thread on the page or open **Comments** in the Console.
- After publication, a page that reads Content at request time shows the new version on its next request. Reload an open tab, or [listen for changes](/docs/content/server-api#refresh-an-open-page) with `EventSource` and refresh the page data. In pull request mode, the change must reach the published branch first.

[Return to the CMS demo](/cms). The demo keeps its edits and sample comments in your tab.

::agent-only
When asked to edit a component, read the collection schema and the draft first. Keep text in Markdown, including headings, links and quotes. Preserve colon-prefixed references and unrecognized fences. Save the whole draft with its digest, read it back and report which version changed. Publish only when asked.
::
