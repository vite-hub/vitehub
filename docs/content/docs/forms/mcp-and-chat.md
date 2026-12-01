---
title: One schema in MCP and chat
description: Draw web forms, MCP elicitations, and Slack or Teams modals from one flat schema and validate every surface with the same rules.
navigation.title: MCP and chat
navigation.order: 12
navigation.kind: Guides
icon: i-lucide-messages-square
---

Reuse one flat form schema to draw web forms, MCP elicitations, and Slack or Teams modals, and validate every answer with the same field errors.

## Which schemas can be drawn

`formFields(form)` reads text, number, integer, boolean, and choice fields from a flat Valibot object schema or any Standard Schema with a Standard JSON Schema, such as Zod. Every surface validates with `checkForm()`, producing the same field errors everywhere.

| Surface | Draw | Validate |
| --- | --- | --- |
| Web form | `AutoForm` or `<form>` with [`useFormAction()`](/docs/forms/vue) | Form route |
| MCP elicitation | `toElicitation(form, { message })` | `readElicitation(form, result)` |
| Slack modal, Teams dialog | `toChatModal(form, { callbackId, title })` | `readChatModal(form, event.values)`, then `chatModalErrors(error, form)` |

See [Schema functions](/docs/forms/server-api#schema-functions) for every function signature.

## Ask in an MCP client

In a [ViteHub MCP server](/docs/mcp/server-api#ask-the-person-for-values) tool, call `elicit(form, { message })` to send and validate in one step. On another MCP server, pass `toElicitation()` to your session, such as `server.elicitInput()` in the MCP TypeScript SDK, and check the answer with `readElicitation()`:

```ts [server/utils/ask-feedback.ts]
import * as v from 'valibot'
import { readElicitation, toElicitation } from 'vite-hub/forms'
import type { ElicitationResult, FormElicitation } from 'vite-hub/forms'

const FeedbackSchema = v.object({
  email: v.pipe(v.string(), v.email('Enter a valid email.')),
  rating: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(5)),
})

export async function askFeedback(elicit: (params: FormElicitation) => Promise<ElicitationResult>) {
  const answer = await elicit(toElicitation(FeedbackSchema, { message: 'How did it go?' }))
  const [error, result] = await readElicitation(FeedbackSchema, answer)
  if (error) return { issues: error.issues }
  return result.action === 'accept' ? { feedback: result.data } : {}
}
```

## Ask in Slack or Teams

`toChatModal()` returns a Chat SDK modal with each input `id` set to the field name, which Slack uses as `block_id`. Booleans render as Yes or No choices. Open the modal with `event.openModal()`, validate in `bot.onModalSubmit()` with `readChatModal()`, and return `chatModalErrors(error, form)` on error.

Slack shows errors next to the existing inputs. Pass the schema to `chatModalErrors()` to place whole-form errors under the first input. Teams replaces the dialog with a text-only error card; it has no inputs to correct or resubmit.

```ts [server/utils/feedback-modal.ts]
import * as v from 'valibot'
import { chatModalErrors, readChatModal, toChatModal } from 'vite-hub/forms'

const FeedbackSchema = v.object({
  email: v.pipe(v.string(), v.email('Enter a valid email.')),
  message: v.pipe(v.string(), v.minLength(5, 'Write a little more.')),
})

export const feedbackModal = toChatModal(FeedbackSchema, { callbackId: 'feedback', title: 'Feedback' })

export async function onFeedbackSubmit(event: { values: Record<string, string> }) {
  const [error, data] = await readChatModal(FeedbackSchema, event.values)
  if (error) return chatModalErrors(error, FeedbackSchema)
  console.info('feedback', data)
  return undefined
}
```

## Ask from an Agent

Pass forms to the `forms()` Agent capability so an Agent can ask a person in Slack to fill in structured fields through a modal. See [Channel attachments and forms](/docs/agents/channel-attachments-forms) for the setup and channel rules.

## What cannot be drawn

Drawing a nested object, list, union of types, or non-object root throws [`FORMS_FIELD_NOT_DRAWABLE`](/docs/forms/diagnostics/forms_field_not_drawable). MCP elicitations also reject numeric choices because MCP options are strings.
