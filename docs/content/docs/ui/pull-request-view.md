---
title: Pull Request View
description: "One pull request: its title, state, branches, checks, reviewers and labels, with a review box on top."
navigation.order: 37.6
navigation.group: Agent work
icon: i-lucide-git-pull-request-arrow
---

`PullRequestView` shows one pull request. The review box sits on top, then the title, the branches, the checks, the description, the reviewers and the labels. The component reads no forge and writes nothing: you pass the data and listen for the events.

::example{name="PullRequestViewExample" height=34}
::

## Installation

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { PullRequestView } from "vite-hub/ui";
```

## Usage

`pull` has the shape of a `forges` `Thread`, so the result of `forge.threads.get()` fits without a conversion. `checks` takes the `Check` list of the head commit. Render the description yourself in the `description` slot, for example with [Markdown](/docs/ui/markdown).

```vue
<script setup lang="ts">
import { Markdown, PullRequestView } from "vite-hub/ui";

const { thread, checks, canReview } = defineProps<{ thread: Thread; checks: Check[]; canReview: boolean }>();
const emit = defineEmits<{ review: [review: { event: "approve" | "request_changes" | "comment"; body: string }] }>();
</script>

<template>
  <PullRequestView :pull="thread" :checks="checks" :can-review="canReview" @submit="emit('review', $event)">
    <template #description>
      <Markdown :markdown="thread.body ?? ''" />
    </template>
  </PullRequestView>
</template>
```

The payload of `submit` has the fields of a `forges` `ReviewInput`. Pass it to `threads.createReview()`.

## Features

- The review box shows only with `can-review`. Comment and Request changes need a summary, or a `pending` count of comments that the review sends.
- The summary works on its own, or you control it with `v-model:summary`. An uncontrolled summary clears after `submit`.
- The check summary opens the list of checks. A list longer than `max-checks` folds behind a "Show more" button.
- A part with no data does not show: no reviewers, no labels, no checks, no branches, no counts.
- `loading` shows a skeleton in place of the pull request.
- The file counts are a button that emits `open` with `{ target: "diff" }`.

## Accessibility

The root is a `section` named by the title, an `h2`. The review box is a `form` named by its heading, and the summary field has a label. The check summary has `aria-expanded` and `aria-controls`. Reviewers, labels and checks are lists. The link to the forge says that it opens a new tab.

## API Reference

### PullRequestView

Renders a `section` with `data-slot="pull-request-view"`. Slots: `review-note` beside the review heading, `before` above the pull request, `description`, and the default slot below the pull request.

#### Props

| Prop                  | Type                                            | Default                      | Description                                                                   |
| --------------------- | ----------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------- |
| `pull`                | `PullRequestViewThread`                         |                              | The pull request.                                                             |
| `checks`              | `PullRequestViewCheck[]`                        |                              | The checks, each with `name`, `state` and an optional `url`.                  |
| `mergeState`          | `"clean" \| "conflicts" \| "blocked" \| "behind"` |                              | Whether the pull request can merge.                                           |
| `maxChecks`           | `number`                                        | `5`                          | How many checks show before the "Show more" button.                           |
| `loading`             | `boolean`                                       | `false`                      | Shows a skeleton in place of the pull request.                                |
| `canReview`           | `boolean`                                       | `false`                      | Shows the review box.                                                         |
| `busy`                | `boolean`                                       | `false`                      | Locks the review box while the app sends the review.                          |
| `pending`             | `number`                                        | `0`                          | Comments that the review sends. With one or more, a review needs no summary.  |
| `summary`             | `string`                                        |                              | The review summary. Use with `v-model:summary`.                               |
| `defaultSummary`      | `string`                                        | `""`                         | The summary at the start.                                                     |
| `reviewLabel`         | `string`                                        | `"Your review"`              | The heading of the review box.                                                |
| `summaryLabel`        | `string`                                        | `"Review summary"`           | The accessible name of the summary field.                                     |
| `summaryPlaceholder`  | `string`                                        | `"Add a summary (optional)"` | The placeholder of the summary field.                                         |
| `approveLabel`        | `string`                                        | `"Approve"`                  | The text of the approve button.                                               |
| `requestChangesLabel` | `string`                                        | `"Request changes"`          | The text of the request changes button.                                       |
| `commentLabel`        | `string`                                        | `"Comment"`                  | The text of the comment button.                                               |

#### Events

| Event            | Payload                                                             | Description                              |
| ---------------- | ------------------------------------------------------------------- | ---------------------------------------- |
| `submit`         | `{ event: "approve" \| "request_changes" \| "comment"; body: string }` | The reader sent a review.                |
| `open`           | `{ target: "diff" }`                                                | The reader asked for the diff.           |
| `update:summary` | `string`                                                            | The reader changed the review summary.   |

## Related

- [Review Diff](/docs/ui/review-diff) shows the changed files.
- [Ticket View](/docs/ui/ticket-view) shows the ticket that the pull request implements.
- [Activity Timeline](/docs/ui/activity-timeline) shows what happened to both.
