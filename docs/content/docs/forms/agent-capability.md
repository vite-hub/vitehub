---
title: Forms capability
description: Give an Agent interactive form tools that open Slack modals or return structured field prompts in other Channels.
navigation.title: Agent capability
navigation.order: 5
icon: i-lucide-clipboard-list
---

`forms()` lets an Agent ask a person for structured values in a chat Channel. Each configured form adds one `ask_<name>` tool backed by `@vite-hub/forms`.

## Add the Capability

Install Forms and Valibot in your Agent app:

```sh
pnpm add @vite-hub/forms valibot
```

The example uses a [Slack Channel](/docs/channels) defined in `server/channels/slack.ts`. Follow the [Slack setup guide](/docs/guides/slack-ai-bot) to configure the adapter and credentials.

Pass one or more forms to `forms()` from `vite-hub/agent/capabilities`. Each entry accepts a `defineForm()` result or a flat Standard Schema object, with an optional title in `{ form, title }`. Use a Valibot schema or one that exposes drawable fields through Standard JSON Schema:

```ts [server/agents/expenses.ts]
import * as v from 'valibot'
import { defineAgent } from 'vite-hub/agent'
import { forms } from 'vite-hub/agent/capabilities'

const expense = v.object({
  email: v.pipe(v.string(), v.email('Enter a valid email.')),
  amount: v.pipe(v.number(), v.minValue(1, 'Enter 1 or more.')),
  reason: v.picklist(['travel', 'food']),
})

export default defineAgent({
  channels: ['slack'],
  capabilities: [forms({ expense })],
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

Each form key must match `/^[a-z][a-z0-9_]{0,40}$/` so the generated tool name `ask_<name>` stays valid. Omitting `title` turns the key into capitalized words (for example `expense_report` becomes `Expense report`). Invalid names, empty maps, non-form values, or blank titles throw `AGENT_FORMS_INVALID` when the Agent loads.

## How `ask_<name>` works

Every `ask_<name>` tool accepts `{ message: string }` (a one-sentence explanation shown on the card) and returns an `AgentFormAskResult`:

| Runtime context | Returned `status` | Behavior |
| --- | --- | --- |
| Inline Slack turn | `'asked'` | Appends a reply card with a button that opens a Slack modal built with `toChatModal()`. ViteHub validates submissions with `readChatModal()` and `chatModalErrors()`, then starts the next turn with the validated JSON values. |
| Other Channels, durable Workflow turns, `runAgent()`, or Schedules | `'unavailable'` | Returns `fields` (`name`, `label`, `type`, `required`, optional `description` and `options`) so the Agent asks for those values in plain text. |

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `<name>` | `AgentForm \| { form: AgentForm, title?: string }` | required | Registers `ask_<name>`. The schema must be a flat Valibot object or expose a flat object through Standard JSON Schema, even when wrapped in `defineForm()`. Supported fields are text, number, integer, boolean, and choice. |

## Limits

- Nested objects, arrays, unions, and non-object root schemas throw [`FORMS_FIELD_NOT_DRAWABLE`](/docs/forms/diagnostics/forms_field_not_drawable) when drawn.
- Anyone in the Slack thread can submit the form within 24 hours; the submission passes through `access()` and `messages.filter` as a message from that person.
- Multi-instance deployments require shared Chat State so modal submissions validate on any server instance.

## Related pages

- [Channel attachments and forms](/docs/agents/channel-attachments-forms#ask-a-person-to-fill-in-a-form)
- [One schema in MCP and chat](/docs/forms/mcp-and-chat)
- [Forms server API](/docs/forms/server-api)
