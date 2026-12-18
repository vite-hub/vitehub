---
title: Review Diff
description: "Read a pull request diff in an order you choose, with collapsible files and comments on lines. Each hunk shows one time."
navigation.order: 37.5
navigation.group: Agent work
icon: i-lucide-git-pull-request
---

`ReviewDiff` shows the files of a pull request as a list of collapsible diffs. Give it `groups` to set a reading order: each group has a title, a summary, and the files or hunks that belong together. Each file and each hunk shows one time, whatever the groups say.

::example{name="ReviewDiffExample" height=34}
::

## Installation

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { ReviewDiff } from "vite-hub/ui";
```

## Usage

`files` takes the file list of GitHub's compare and pull request APIs: `path` (GitHub calls it `filename`), `patch`, `status`, and `previousPath` for a renamed file.

```vue
<script setup lang="ts">
import { ReviewDiff, type ReviewDiffFile } from "vite-hub/ui";

const files: ReviewDiffFile[] = [
  { path: "src/status.ts", status: "modified", patch: "@@ -1,3 +1,4 @@\n ..." },
  { path: "docs/status.png", status: "modified" },
];
</script>

<template>
  <ReviewDiff :files="files" />
</template>
```

Without `groups`, the files show in the given order. A file with more changed lines than `collapseAbove` starts closed. A file without `patch`, such as a binary file, a very large one or a pure rename, shows as one row with a note.

## Features

- A reading order of groups, each with a heading and a summary.
- A group can take a whole file or only some hunks of it.
- Every hunk shows one time. The hunks that no group cites go into a last group.
- Each file is a disclosure button with its path, status, and the count of added and deleted lines.
- Comments on lines render through a slot, so your app owns the comment UI.

## Reading Order

A group lists files by `path`. Add `hunks`, the 0-based indexes of the hunks in the patch of that file, to show only a part of the file.

```ts
import type { ReviewDiffGroup } from "vite-hub/ui";

const groups: ReviewDiffGroup[] = [
  {
    id: "labels",
    title: "New status labels",
    summary: "The label of a run changes, and a test covers both labels.",
    files: [{ path: "src/status.ts", hunks: [0] }, { path: "test/status.test.ts" }],
  },
];
```

The component keeps these rules, so a wrong order never hides a change:

- A hunk that two entries cite shows only for the first entry.
- An entry with an unknown path or a hunk index out of range is ignored.
- All files and hunks that no group shows go into a last group. `otherLabel` sets its title.

## Comments On Lines

`annotations` maps a file path to Pierre's `DiffLineAnnotation` items. Each item names a `side`, a `lineNumber`, and your `metadata`. The `annotation` slot renders each one below its line.

```vue
<ReviewDiff :files="files" :annotations="{ 'src/status.ts': [{ side: 'additions', lineNumber: 2, metadata: comment }] }">
  <template #annotation="{ file, annotation }">
    <CommentCard :path="file.path" :comment="annotation.metadata" />
  </template>
</ReviewDiff>
```

To let a reader start a comment, bind `v-model:selected-lines` to a ref that starts as an empty object; while the value is `undefined`, selection stays off. Each diff then shows Pierre's gutter button on the hovered line. A click, or a drag across lines, writes the range under the path of the file. Show your comment form for that range, for example as an annotation on its last line.

```vue
<script setup lang="ts">
import { ref } from "vue";
import type { ReviewDiffSelectedLines } from "vite-hub/ui";

const selected = ref<ReviewDiffSelectedLines>({});
</script>

<template>
  <ReviewDiff v-model:selected-lines="selected" :files="files" />
</template>
```

## Accessibility

- Each file header is a `button` with `aria-expanded`. It names the body it opens with `aria-controls`.
- Each group is a `section` with an `h3` heading.
- The gutter button needs a pointer. Give keyboard readers another way to start a comment, such as a button in the `file-header` slot or in your comment list.
- The `file-header` slot renders inside a button. Put only text and inline elements there.

## API Reference

The root has `data-slot="review-diff"`. The parts are `review-diff-group`, `review-diff-group-header`, `review-diff-group-title`, `review-diff-group-summary`, `review-diff-file`, `review-diff-file-header`, `review-diff-file-body`, and `review-diff-annotation`. `review-diff-file` has `data-status` and, when it is open, `data-open`.

### ReviewDiff

#### Props

| Prop                   | Type                                          | Default                                      | Description |
| ---------------------- | --------------------------------------------- | -------------------------------------------- | ----------- |
| `files`                | `ReviewDiffFile[]`                            | Required                                     | The changed files: `path`, `patch`, `status`, `previousPath`. |
| `groups`               | `ReviewDiffGroup[]`                           |                                              | The reading order: `id`, `title`, `summary`, and `files` with `path` and `hunks`. |
| `annotations`          | `Record<string, DiffLineAnnotation[]>`        |                                              | Line annotations by file path. |
| `selectedLines`        | `Record<string, SelectedLineRange \| null>`   |                                              | Selected line range by file path. Use `v-model:selected-lines`. |
| `defaultSelectedLines` | `Record<string, SelectedLineRange \| null>`   |                                              | Start value when you do not control `selectedLines`. |
| `collapseAbove`        | `number`                                      | `400`                                        | A file with more changed lines starts closed. |
| `otherLabel`           | `string`                                      | `"Other changes"`                            | Title of the group for hunks that no group cites. |
| `noPatchLabel`         | `string`                                      | `"No diff to show for this file."` | Note for a file without `patch`. |

#### Events

| Event | Description |
| --- | --- |
| `update:selectedLines` | The reader selected lines in a file. Gets the ranges of all files by path. |

#### Slots

| Slot           | Props                              | Description |
| -------------- | ---------------------------------- | ----------- |
| `group-header` | `{ group }`                        | Content of the group heading. The default is the title. |
| `file-header`  | `{ file, additions, deletions }`   | Content of the file header. The counts are for the hunks that this row shows. |
| `annotation`   | `{ file, annotation }`             | Content below the line of one annotation. The component adds a small padding around it. |
| `chevron`      |                                    | Icon of the file header. |

## Related

- [Diff](/docs/ui/diff) renders one file.
- [Code view](/docs/ui/code-view) renders full files and mixed file and diff lists.
- [Code review block](/docs/ui/blocks/code-review) combines a tree, a diff, and a trace.
