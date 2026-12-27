---
title: Message
description: "Lay out one conversation turn with an avatar, a header, content, and a footer."
navigation.order: 10
navigation.group: Parts
icon: i-lucide-message-square-text
---

`Message` is one row of a conversation. It aligns the turn to the start or end and holds an avatar, header, content, and footer. Put a [Bubble](/docs/ui/bubble), a [Trace](/docs/ui/trace), or other content in `MessageContent`. The parts match the names, props, and `data-slot` attributes of the [shadcn/ui Message](https://ui.shadcn.com/docs/components/message).

::example{name="MessageExample" height=25}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="message"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the parts. In Vue with Vite, import them from `vite-hub/ui`:

```ts
import { Message, MessageAvatar, MessageContent, MessageFooter, MessageGroup, MessageHeader } from "vite-hub/ui";
```

## Usage

```vue
<template>
  <Message>
    <MessageAvatar>
      <UAvatar src="/agent.png" alt="Agent" />
    </MessageAvatar>
    <MessageContent>
      <Bubble variant="soft">
        <BubbleContent>The lockfile was out of date.</BubbleContent>
      </Bubble>
    </MessageContent>
  </Message>
</template>
```

`Message` handles the row layout, with default styles in the `components` layer of `vite-hub/ui/styles.css` so utility classes such as `class="max-w-lg"` override them. Put the visible surface in it with [Bubble](/docs/ui/bubble). To scroll a conversation, use [Message Scroller](/docs/ui/message-scroller).

## Composition

```text
MessageGroup
└── Message
    ├── MessageAvatar
    └── MessageContent
        ├── MessageHeader
        ├── Bubble, Trace, or other content
        └── MessageFooter
```

## Avatar

`MessageAvatar` shows an avatar next to the message. Set `align="end"` on the message to align it to the end of the conversation.

::example{name="MessageAvatarExample" height=20}
::

## Group

Stack consecutive messages from one sender. Put an empty `MessageAvatar` on earlier messages, so they align with the last one's avatar.

::example{name="MessageGroupExample" height=8}
::

## Header and Footer

Use `MessageHeader` for a sender name and `MessageFooter` for details, such as delivery or read status. Without a framed bubble, they align with the unframed content.

::example{name="MessageHeaderFooterExample" height=12}
::

## Actions

Put actions in `MessageFooter`, such as copy, retry, or feedback buttons.

::example{name="MessageActionsExample" height=14}
::

## Attachment

Put an [Attachment](/docs/ui/attachment) in `MessageContent` next to the bubble to show an image or file.

::example{name="MessageAttachmentExample" height=30}
::

## Accessibility

`Message` is a layout wrapper with no role. Its content gives the semantics.

### Label icon-only actions

Footer action buttons often show only an icon. Give each one an `aria-label`.

```vue
<MessageFooter>
  <UButton color="neutral" variant="ghost" size="sm" square icon="i-lucide-copy" aria-label="Copy" />
</MessageFooter>
```

### Status updates

The parts do not announce new messages. When new turns arrive while the reader waits, put the conversation in an element with `role="log"`, as [Chat](/docs/ui/chat) does. For a message in progress, use a [Marker](/docs/ui/marker#status) with `role="status"`.

## API Reference

### Message

Renders a `div` with `data-slot="message"`.

#### Props

| Prop    | Type               | Default   | Description                                       |
| ------- | ------------------ | --------- | ------------------------------------------------- |
| `align` | `"start" \| "end"` | `"start"` | Message alignment in the conversation. |

### MessageGroup

Stacks consecutive messages from one sender. No props. Renders a `div` with `data-slot="message-group"`.

### MessageAvatar

The avatar at the bottom of the message. With a `MessageFooter`, it moves up to stay next to the content. No props. Renders a `div` with `data-slot="message-avatar"`.

### MessageContent

Holds the header, content, and footer. No props. Renders a `div` with `data-slot="message-content"`.

### MessageHeader

Content above the message, such as a sender name, on the message side. No props. Renders a `div` with `data-slot="message-header"`.

### MessageFooter

Content below the message, such as status or actions, on the message side. No props. Renders a `div` with `data-slot="message-footer"`.

Each part passes `class` and other attributes to its element.

## Related

See [Bubble](/docs/ui/bubble) and [Chat message](/docs/ui/chat-message).
