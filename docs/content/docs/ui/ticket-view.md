---
title: Ticket View
description: "One ticket of any tracker: its state among the ordered states, people, labels, linked pull requests and a checklist."
navigation.order: 37.7
navigation.group: Agent work
icon: i-lucide-ticket
---

`TicketView` shows one ticket, such as a Linear issue or a GitHub issue. The component knows no tracker: you pass the ticket and listen for the events.

::example{name="TicketViewExample" height=30}
::

## Installation

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { TicketView } from "vite-hub/ui";
```

## Usage

`ticket` has the shape of a `Ticket` of `@vite-hub/forge/tickets`. Pass the capabilities of the tracker as `can-set-state` and `can-check`, and write the change when an event arrives.

```vue
<script setup lang="ts">
import { Markdown, TicketView } from "vite-hub/ui";

const { ticket, capabilities } = defineProps<{ ticket: Ticket; capabilities: TicketCapabilities }>();
const emit = defineEmits<{ state: [id: string]; item: [id: string, done: boolean] }>();
</script>

<template>
  <TicketView
    :ticket="ticket"
    :can-set-state="capabilities.setState"
    :can-check="capabilities.setChecklistItem"
    @move="emit('state', $event.state.id)"
    @check="emit('item', $event.item.id, $event.done)"
  >
    <template #description>
      <Markdown :markdown="ticket.description ?? ''" />
    </template>
  </TicketView>
</template>
```

## Features

- The current state shows among `ticket.states`, in the order of the tracker. With `can-set-state`, each state is a button that emits `move`.
- With `can-check`, each checklist item is a checkbox that emits `check`. Without it, the checklist is a read-only list.
- The component does not change the ticket. A state or a checkbox changes when you pass the new ticket.
- A click on a linked pull request emits `open`. With a `url` it is a link: call `event.preventDefault()` to show the pull request in your app. Without a `url` it is a button.
- A part with no data does not show: no assignees, no priority, no labels, no pull requests, no checklist.
- `loading` shows a skeleton in place of the ticket.

## Accessibility

The root is a `section` named by the title, an `h2`. The states are a group of buttons with `aria-pressed`, or an ordered list with `aria-current="step"` when the reader cannot change the state. Each read-only checklist item has an icon named "Done" or "Not done".

## API Reference

### TicketView

Renders a `section` with `data-slot="ticket-view"`. Slots: `before` above the ticket, `description`, and the default slot below the ticket.

#### Props

| Prop          | Type               | Default          | Description                                             |
| ------------- | ------------------ | ---------------- | ------------------------------------------------------- |
| `ticket`      | `TicketViewTicket` |                  | The ticket.                                             |
| `loading`     | `boolean`          | `false`          | Shows a skeleton in place of the ticket.                |
| `canSetState` | `boolean`          | `false`          | Lets the reader move the ticket to another state.       |
| `canCheck`    | `boolean`          | `false`          | Lets the reader check and uncheck the checklist items.  |
| `busy`        | `boolean`          | `false`          | Locks the states and the checklist while the app writes. |
| `stateLabel`  | `string`           | `"Ticket state"` | The accessible name of the states.                      |

#### Events

| Event   | Payload                                                  | Description                                  |
| ------- | -------------------------------------------------------- | -------------------------------------------- |
| `move`  | `{ state: TicketViewState }`                             | The reader picked another state.             |
| `check` | `{ item: TicketViewChecklistItem; done: boolean }`       | The reader checked or unchecked an item.     |
| `open`  | `{ pullRequest: TicketViewPullRequest; event: MouseEvent }` | The reader opened a linked pull request.     |

## Related

- [Pull Request View](/docs/ui/pull-request-view) shows the pull request that implements the ticket.
- [Activity Timeline](/docs/ui/activity-timeline) shows the events of the ticket.
