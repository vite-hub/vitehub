---
title: Activity Timeline
description: "Events from a pull request, a ticket, comments and checks in one list, merged by time and grouped by day."
navigation.order: 37.8
navigation.group: Agent work
icon: i-lucide-history
---

`ActivityTimeline` shows what happened, from more than one source, as one list. It sorts the events by time and groups them by day. Each event has an icon for its source, the actor, one line of text, and a relative time.

::example{name="ActivityTimelineExample" height=26}
::

## Installation

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { ActivityTimeline, mergeActivity } from "vite-hub/ui";
```

## Usage

An event has an `id`, a `source`, a time `at`, and a `summary` without the actor. It can have a `url` or `selectable: true`. A `TicketEvent` of `@vite-hub/forge/tickets` needs only a `source`. `mergeActivity()` merges the lists of each source into one list by time:

```vue
<script setup lang="ts">
import { ActivityTimeline, mergeActivity, type ActivityTimelineEvent } from "vite-hub/ui";

const { ticket, pull } = defineProps<{ ticket: TicketEvent[]; pull: ActivityTimelineEvent[] }>();
const events = computed(() => mergeActivity([ticket.map(event => ({ ...event, source: "ticket" })), pull]));
</script>

<template>
  <ActivityTimeline :events="events" />
</template>
```

The component has an icon for the sources `pull_request`, `ticket`, `comment` and `check`. For another source, or for your own mark, use the `icon` slot:

```vue
<ActivityTimeline :events="events">
  <template #icon="{ event }">
    <GitHubMark v-if="event.source === 'pull_request'" />
  </template>
</ActivityTimeline>
```

## Features

- `order` puts the oldest or the newest event first. The oldest is first by default. Events with the same time keep the order that you gave.
- Each day has a heading. Before the page mounts, a day is the UTC day, so the server and the browser agree. Then it is the day of the reader, or of `time-zone`.
- An event with a `url` is a link, and a click emits `select`. Call `event.preventDefault()` to handle the click in your app.
- An event with `selectable: true` and no `url` is a button that emits `select`, for example to open the thread of a comment. Other events are plain text.
- With no events, the timeline shows `empty-label`, or the `empty` slot.
- `loading` shows a skeleton.

## Helpers

| Function                               | Returns                 | Description                                                                         |
| -------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------- |
| `mergeActivity(lists, order?)`         | `ActivityTimelineEvent[]` | One new list sorted by time, `"oldest"` first by default. Equal times keep their order. |
| `groupActivityByDay(events, timeZone?)` | `ActivityTimelineDay[]` | Consecutive events of the same day, as `{ day: "2026-12-18", events }`.             |

## Accessibility

The root is a `section` with the name `label`. Each day is an `h3` with a `time`, above an ordered list. Each event has a `time` with the exact moment in `datetime`, and the tooltip of [Relative Time](/docs/ui/relative-time). The icons are decorative.

## API Reference

### ActivityTimeline

Renders a `section` with `data-slot="activity-timeline"` and `data-order`. Slots: `icon`, with the `event`, and `empty`.

#### Props

| Prop         | Type                      | Default             | Description                                                      |
| ------------ | ------------------------- | ------------------- | ---------------------------------------------------------------- |
| `events`     | `ActivityTimelineEvent[]` | Required            | The events, in any order.                                        |
| `order`      | `"newest" \| "oldest"`    | `"oldest"`          | Which event comes first.                                         |
| `timeZone`   | `string`                  |                     | The IANA time zone of the days. The default is the reader's zone. |
| `locale`     | `string`                  | `"en"`              | A BCP 47 tag for the dates and the times.                        |
| `loading`    | `boolean`                 | `false`             | Shows a skeleton in place of the events.                         |
| `label`      | `string`                  | `"Activity"`        | The accessible name of the timeline.                             |
| `emptyLabel` | `string`                  | `"No activity yet"` | The text when there are no events.                               |

#### Events

| Event    | Payload                                             | Description                        |
| -------- | --------------------------------------------------- | ---------------------------------- |
| `select` | `{ item: ActivityTimelineEvent; event: MouseEvent }` | The reader opened a link or a selectable event. |

## Related

- [Pull Request View](/docs/ui/pull-request-view) and [Ticket View](/docs/ui/ticket-view) show the two subjects of the events.
- [Relative Time](/docs/ui/relative-time) writes the time of each event.
