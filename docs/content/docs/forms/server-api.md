---
title: Forms server API
description: Every option of defineForm(), the route of a form, the inbox, one schema on every surface, and guardRequest().
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code
---

## `defineForm()`

`server/forms/<name>.ts` default-exports `defineForm()`. The name is lowercase letters, digits, and dashes. The route is `POST <base>_vitehub/forms/<name>`.

| Option | Default | Does |
| --- | --- | --- |
| `schema` | required | A Standard Schema of the fields. |
| `authorize` | anyone | `true` lets only signed-in users send. A function `({ request, user, session }) => boolean \| Response` decides each request. See [Protect a form](#protect-a-form). |
| `rateLimit` | `{ limit: 5, window: "1m" }` | A budget for each sender address. `true` keeps the default. `false` turns it off. |
| `honeypot` | `"website"` | A field that bots fill. A filled field gets a fake success and is not stored. `true` keeps the default. `false` turns it off. |
| `maxBytes` | 64 KB | The largest body. |
| `origins` | the app's origin | Other origins that may post an HTML form. The route sends no CORS headers, so `fetch` works only from the app's origin. Behind a TLS proxy, the app's origin comes from `X-Forwarded-Proto` and `X-Forwarded-Host`. |
| `store` | `true` | Keep messages in the Database. With `false`, set `notify` or `onSubmit`. |
| `notify.email` | none | `{ to, from?, subject?, replyTo? }`. `replyTo` names the field that holds the sender's email. |
| `onSubmit` | none | Runs after validation and before the message is stored. Return a `Response` to answer with it and store nothing. |

```ts [server/forms/report.ts] fragment
export default defineForm({
  schema: ReportSchema,
  // Reject a report about a page that does not exist
  onSubmit: async ({ data }) => (await pageExists(data.target)) ? undefined : new Response('Not found', { status: 404 }),
})
```

### Protect a form

`authorize: true` lets only signed-in users send the form. To check more, such as a role, pass a function. It gets the whole [Auth](/docs/auth) user, with every field of your Auth Definition, and the Auth Session:

```ts [server/forms/art.ts] fragment
import { hasRole } from 'vite-hub/auth'

export default defineForm({
  schema: ArtSchema,
  authorize: ({ user }) => hasRole(user, 'admin'),
})
```

The function also runs for a signed-out caller, with `user` and `session` set to `null`, so a form can accept guests and members. Return `false` to answer 403, or 401 when the caller is signed out. Return a `Response` to answer with it. A stored message keeps only the `id`, `name`, and `email` of the user.

To protect many forms with one rule, add an [access route](/docs/auth/server-api#authorize-access-routes) for the form routes in `server/auth.ts`. A form that you add later gets the same rule, so you cannot forget it:

```ts [server/auth.ts] fragment
access: { routes: [{ route: '/_vitehub/forms/**', role: 'admin' }] },
```

### Share options

To give many forms the same options, export them from one file and spread them into each form. Write `as const`, so `true` and `false` keep their types:

```ts [server/utils/forms.ts] fragment
export const adminForm = { authorize: true, rateLimit: false, maxBytes: 256 * 1024 } as const
```

```ts [server/forms/art.ts] fragment
export default defineForm({
  ...adminForm,
  schema: ArtSchema,
  store: false,
  onSubmit: async ({ data }) => { /* save the draft */ },
})
```

Write `store` in the form file itself. The build reads it there to know if the app needs a Database, and it does not follow a spread.

For requests that accept JSON instead of HTML, such as those from `submitForm()`, a thrown error in `onSubmit` answers as it does in any server route:

- h3 `createError({ status: 400, message })` answers that status and message.
- A ViteHub error answers its status and `code`, such as 409 for `WORKSPACE_CONFLICT` when a Content save loses a race.
- Any other error answers 500 and hides its message.

For requests that accept HTML, such as native form posts, the framework handles the error. It may return 500 for a thrown ViteHub conflict.

To show a message under a field, return `Response.json({ message, issues: [{ message, path: ['title'] }] }, { status: 400 })`.

## The request

The route takes JSON, URL-encoded, or multipart bodies. Two fields are not form data:

- `_page`: the app path of the form. Default: the `Referer`, when it is on your origin.
- `_anchor`: `{ selector, exact, prefix, suffix }`, the sentence that the sender selected. It is the text anchor of [Comments](/docs/comments), so `resolveAnchor({ kind: "text", ...anchor })` of `@vite-hub/comments/client` finds the sentence again.

| Answer | When |
| --- | --- |
| `201 { id }` | A JSON response: the message is stored, or sent with `store: false`. |
| `202` | A JSON response: the honeypot is filled. |
| `303` | A URL-encoded or multipart form that accepts HTML: back to the page with `?form=<name>.sent` after success or a filled honeypot, or `?form=<name>.error` after a size, access, rate-limit, parsing, or validation failure. |
| `400 { message, issues }` | A JSON response: the body does not match the schema. Each issue has `message` and `path`. `400 { message }` when the `Idempotency-Key` is not a UUID. |
| `401`, `403` | A JSON response: `authorize` refused. A rejected `Origin` always gets `403` JSON. Requests without `Origin` may pass. A `Response` that `authorize` returns is sent as it is. |
| `413`, `415`, `429` | A JSON response: too large, not a form body, or over the rate limit. An unsupported content type always gets `415` JSON. |
| `409` | A JSON response: the store holds a reservation for the `Idempotency-Key` but has no completed submission. Try again in a moment. |
| `422` | A JSON response: the `Idempotency-Key` belongs to a stored message with other values, or of another form. |

### Retries

A retry after a network error must not store the message twice. `submitForm()`, `useFormAction()`, `AutoForm`, and `useFormSubmit()` send an `Idempotency-Key` header: a UUID for each message. After a failure, a retry with the same values sends the same key. The route stores the message with the key as its id. Once the store commits the submission, a retry with that key (such as after a lost response) gets the same `201 { id }`, and `onSubmit` and the email do not run again.

The store reserves the key before running `onSubmit`, even when requests go to different servers that share the store. A retry gets `409` until the reservation becomes a submission. If the hook returns a `Response` or throws, Forms releases the key without saving the submission. If the final write to publish the submission fails after `onSubmit`, the store makes a best-effort attempt to release the reservation before failing the request: when cleanup succeeds, a retry with the same key can store the submission and runs `onSubmit` again; when cleanup fails, or when a server stops before finishing or releasing a database reservation, the reservation stays pending and retries with that key continue to get `409` even after the database recovers. The reservation does not appear in the inbox. A form with `store: false` does not reserve keys or deduplicate retries.

Pass `idempotencyKey` to `submitForm()` to choose the key, such as one key for each time a dialog opens.

The method, content type, and origin checks run before HTML redirects are enabled. A `Response` that `authorize` or `onSubmit` returns is sent to the caller. A native browser form follows a redirect. `submitForm()` does not follow it or report the message as sent.

The rate limit counts in each server process, or in Rate Limit when its KV store is shared. See [Limits](/docs/forms/limits-and-errors#limits).

## The inbox

Each message is a row of `vitehub_form_submissions`: the form, the data as JSON, the page, the anchor, the user, a status (`open`, `done`, or `spam`), and the times. A change to a schema needs no migration.

The `forms.list`, `forms.get`, and `forms.mark` operations read and change it. The Console, `vitehub forms`, and MCP call them. Access to the Forms section of the Console decides who may.

In server code, `installedForms()` from `vite-hub/forms/runtime` returns the inbox. Each call returns `[error, data]`. The inbox checks no access, so do not return it from a public route:

```ts [server/utils/open-messages.ts] fragment
import { installedForms } from 'vite-hub/forms/runtime'

/** The open messages of the contact form, such as for a daily digest. */
export async function openMessages() {
  const [error, messages] = await installedForms()!.inbox.list({ form: 'contact', status: 'open' })
  if (error) throw error
  return messages
}
```

## One schema on every surface

The schema of a form also draws an MCP elicitation and a chat modal, and checks their answers. `formFields(form)` reads the fields of a flat form: text, a number, a whole number, true or false, or a choice. It reads a Valibot object, or any Standard Schema that has a Standard JSON Schema, such as the Zod input of an Agent tool. Every surface checks the answer with `checkForm()`, the same check as the route, so the same values give the same errors everywhere.

| Surface | Draw it | Check the answer |
| --- | --- | --- |
| Web form | `AutoForm`, or a native `<form>` with [`useFormAction()`](/docs/forms/vue) | The route of the form |
| MCP elicitation | `toElicitation(form, { message })` | `readElicitation(form, result)` |
| Slack modal, Teams dialog | `toChatModal(form, { callbackId, title })` | `readChatModal(form, event.values)`, then `chatModalErrors(error, form)` |

In a tool of the [ViteHub MCP server](/docs/mcp/server-api#ask-the-person-for-values), call `elicit(form, { message })` of the handler. It does both steps for you. For another MCP server, `toElicitation()` returns the params of an `elicitation/create` request in form mode. Send them through its session, such as `server.elicitInput()` of the MCP TypeScript SDK.

```ts [server/utils/ask-feedback.ts]
import * as v from 'valibot'
import { readElicitation, toElicitation } from 'vite-hub/forms'
import type { ElicitationResult, FormElicitation } from 'vite-hub/forms'

const FeedbackSchema = v.object({
  email: v.pipe(v.string(), v.email('Enter a valid email.')),
  rating: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(5)),
})

/** `elicit` sends `elicitation/create` through an MCP client session. */
export async function askFeedback(elicit: (params: FormElicitation) => Promise<ElicitationResult>) {
  const answer = await elicit(toElicitation(FeedbackSchema, { message: 'How did it go?' }))
  const [error, result] = await readElicitation(FeedbackSchema, answer)
  if (error) return { issues: error.issues }
  return result.action === 'accept' ? { feedback: result.data } : {}
}
```

`toChatModal()` returns a Chat SDK modal. The id of each input is the field name, so Slack gets one input block for each field with the field name as its `block_id`. A true or false field is a Yes or No choice. Open it with `event.openModal()`, and check the submission in `bot.onModalSubmit()`. `chatModalErrors(error, form)` answers `{ action: "errors", errors }`, which the Slack adapter sends as `response_action: "errors"`, so each error shows under its input. A modal shows errors only under inputs, so an error of the whole form, such as a check across two fields, shows under the first input:

```ts [server/utils/feedback-modal.ts]
import * as v from 'valibot'
import { chatModalErrors, readChatModal, toChatModal } from 'vite-hub/forms'

const FeedbackSchema = v.object({
  email: v.pipe(v.string(), v.email('Enter a valid email.')),
  message: v.pipe(v.string(), v.minLength(5, 'Write a little more.')),
})

/** Pass it to `event.openModal()` of a Chat SDK action or slash command. */
export const feedbackModal = toChatModal(FeedbackSchema, { callbackId: 'feedback', title: 'Feedback' })

/** The handler of `bot.onModalSubmit('feedback', ...)`. */
export async function onFeedbackSubmit(event: { values: Record<string, string> }) {
  const [error, data] = await readChatModal(FeedbackSchema, event.values)
  if (error) return chatModalErrors(error, FeedbackSchema)
  console.info('feedback', data)
  return undefined
}
```

A field that a surface cannot draw throws [`FORMS_FIELD_NOT_DRAWABLE`](/docs/forms/diagnostics/forms_field_not_drawable) when you draw it: a nested object, a list, a union of types, or a root that is not an object. An MCP elicitation also refuses a choice of numbers, because MCP choices are text.

## `guardRequest()`

`@vite-hub/forms/guard` exports the checks of the route for other public writes. It returns `[response]` when a check stops the request, else the fields:

```ts fragment
import { guardRequest } from '@vite-hub/forms/guard'

const [stopped, guarded] = await guardRequest(request, {
  key: 'votes',
  rateLimit: { limit: 10, window: '1h' },
  // Runs before the rate limit and the body, with a copy of the request. Return a status and a message, or a Response, to stop it.
  check: async request => await signedIn(request) ? undefined : { status: 401, message: 'Sign in to vote.' },
}, { rateLimit: countRequests })
if (stopped) return stopped
guarded.body // the fields, without _page, _anchor, and the honeypot
```

The guard counts requests only with the `rateLimit` service of its third argument: `(request, key, policy) => Promise<{ allowed, retryAfter? }>`. Without it, `rateLimit` has no effect. The Forms route passes its own.
