---
title: Agent Channel attachments and forms
navigation.title: Attachments and forms
description: Send Agent Channel file attachments to model and provider Drivers, export them with history, and ask people to fill in interactive forms.
navigation.order: 40.3
navigation.group: Channels
icon: i-lucide-paperclip
navigation.kind: Guides
---

## Handle attachments

Adapter Channels keep incoming images, audio, and files as typed message parts.

- Attachments on the message being answered are current Agent input.
- History attachments are not current input. ViteHub does not download old media again, and the header marks each one `(not shown)`.
- Codex and Claude Code Drivers get the 4 newest history photos again. To change that number, or to send history photos to another Driver, set [`triggerHistory.maxImages`](/docs/agents/chat-history-sessions#send-recent-history-photos).

Every Channel that gives normalized `replyTo.attachments` gets this behavior. Thread ids, link previews, and URLs in text are not reply content, and ViteHub never resolves them. If a provider does not normalize its native reply into `replyTo`, fix its adapter. Do not guess a thread root in the Agent.

### Attachments in model-backed Drivers

A model-backed Driver sends inline data and adapter-owned `fetchData` to the model within one Invocation budget. The budget is 25 MiB by default. Lower it with `driver.execution.attachments.maxBytes`.

A URL-only attachment stays a typed reference, and the server never fetches it. Resolve private files in the Channel adapter, so its authentication, destination checks, timeouts, and size limits apply.

### Attachments in provider-backed Drivers

A provider-backed Driver is a coding agent such as Codex or Claude Code. It materializes inline data and app-owned `fetchData` results for the provider.

- The Driver fetches no URL from the host. The app must validate and resolve URL-only attachments through `fetchData`.
- With adapter-owned content, ViteHub removes provider download URLs and rehydration metadata, so signed URLs stay out of durable Workflow input.

### Attachments in the history export

The history export archives inline data, sized adapter-owned `fetchData`, and Blob data. The limits are 25 MiB of attachments and 35 MiB in total.

- A lazy adapter read needs a trustworthy non-negative `size` within the remaining budget.
- URL-only attachments stay unavailable, because the server cannot guess which hosts you trust. Store their bytes through the adapter to keep them.
- The export stops waiting for each provider or adapter read after 30 seconds or on abort. Chat SDK history and `fetchData` cannot be cancelled, so the adapter's I/O can finish later.
- An attachment that is over budget, malformed, unsized for a lazy read, fails rehydration, or is otherwise unreadable stays in `history.json` as an unavailable reference.
- The export fails rather than exceed its total limit.

See [the export commands](/docs/agents/channel-conversations#operations-and-commands).

## Ask a person to fill in a form

Some answers have a shape, such as an expense with an email, an amount, and a reason. Give the Agent the form with `forms()`. Each form adds one tool, `ask_<name>`, that the Agent calls when it needs the answer:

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

A Slack modal opens only after a person clicks or types a command, so the Agent cannot open it alone. The flow has four steps:

1. The Agent calls `ask_expense` with one sentence on why it asks. Its reply comes with a card that has a **Fill in Expense** button.
2. A click on the button opens a Slack modal, with one input for each field of the form.
3. ViteHub checks the values with the form schema. A bad value shows its error under its input, and the Agent does not run.
4. Good values close the modal. If the Channel accepts the answer, ViteHub marks the card "filled in by" and starts the next turn. The person's message has the checked values as JSON.

A form is a `defineForm()` result from `vite-hub/forms`, or a flat Standard Schema object, such as a Valibot or Zod object. Pass `{ form, title }` to set the title of the button and the modal. The default title is the name in words. Each field must be text, a number, true or false, or a choice. See [one schema in MCP and chat](/docs/forms/mcp-and-chat).

| Where the tool runs | What happens |
| --- | --- |
| Inline Slack turn | The button opens the form. |
| Other Channels, such as Teams, Telegram, Discord, and web chat, durable Workflow turns, `runAgent()`, or Schedules | The tool returns `status: "unavailable"` and the fields, so the Agent asks for them in its reply. ViteHub does not validate the reply against the form schema. |

Rules for answers:

- Anyone in the thread can fill in the form within 24 hours.
- The answer goes through `access()` and `messages.filter` as a message from that person. A rejected answer leaves the button available.
- Chat State stores the modal context and makes sure that only the first accepted answer reaches the Agent.
- With more than one server process, use shared Chat State. In-memory State cannot accept a submission on a different process from the one that opened the modal.
- The tool calls show in the Invocation trace as `ask_<name>`.

## Next steps

::card-group
:::card{title="Admission and delivery" icon="i-lucide-inbox" to="/docs/agents/channel-messages"}
Choose which messages start the Agent and how replies return.
:::

:::card{title="Conversations" icon="i-lucide-scroll-text" to="/docs/agents/channel-conversations"}
See, export, and keep Channel conversations.
:::

:::card{title="Chat History and sessions" icon="i-lucide-messages-square" to="/docs/agents/chat-history-sessions"}
Choose which prior messages and photos reach the model.
:::
::
