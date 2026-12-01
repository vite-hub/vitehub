---
title: Forms server API
description: Define forms with defineForm(), protect them with authorize, read the inbox, reuse one schema on MCP and chat modals, and guard routes with guardRequest().
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code
---

Define form routes with `defineForm()`, protect them with Auth, read stored messages from the inbox, draw MCP elicitations and chat modals from one schema, or reuse the request guard with `guardRequest()`.

## `defineForm()`

Default-export `defineForm()` from `server/forms/<name>.ts`. Names use lowercase letters, digits, and dashes. Each file mounts at `POST <base>_vitehub/forms/<name>`.

```ts [server/forms/report.ts] fragment
import { defineForm } from 'vite-hub/forms'

export default defineForm({
  schema: ReportSchema,
  onSubmit: async ({ data }) => (await pageExists(data.target)) ? undefined : new Response('Not found', { status: 404 }),
})
```

| Option | Default | Behavior |
| --- | --- | --- |
| `schema` | required | Valibot, Zod, or ArkType Standard Schema. Output must be JSON data. |
| `authorize` | anyone | `true` requires a signed-in Auth user. A callback `({ request, user, session }) => boolean \| Response` decides each request. See [Protect a form](#protect-a-form). |
| `rateLimit` | `{ limit: 5, window: '1m' }` | Per-address fixed window. `limit` is an integer of `1` or more; `window` uses `ms`, `s`, `m`, `h`, or `d`. `true` keeps the default; `false` disables it. |
| `honeypot` | `'website'` | Field bots fill. A non-empty string value gets a fake success and skips validation, `onSubmit`, email, and storage. `true` keeps the default; `false` disables it. |
| `maxBytes` | `65536` | Largest body in bytes. Whole number of `1024` or more. |
| `origins` | app origin | Extra origins allowed to post an HTML form, such as `https://example.com`. No CORS headers are sent, so `fetch()` works only from the app origin. Behind a TLS proxy, the app origin comes from `X-Forwarded-Proto` and `X-Forwarded-Host`. |
| `store` | `true` | Save messages in the Database. With `false`, set `notify` or `onSubmit`. |
| `notify.email` | none | `{ to, from?, subject?, replyTo? }`. `to` is one address or a list. `subject` is a string or `(data) => string`, defaulting to `New <name> form message`. `replyTo` names the sender email field. |
| `onSubmit` | none | `(submission, { request }) => void \| Response \| Promise<void \| Response>`. Runs after validation and before storage. |

`onSubmit` receives `{ id, form, data, page, anchor, user, status, createdAt, updatedAt }` and `{ request }`. Return `undefined` to store and notify, or return a `Response` to answer with it and store nothing. You need no `try`/`catch` to fail a request: a thrown h3 `createError({ status })` answers with that status, and any other thrown error answers `500`, without storing the submission.

### Protect a form

Set `authorize: true` to require a signed-in [Auth](/docs/auth) user. If the app has no Auth, the forms handler throws `FORMS_C0001` when it loads.

Pass a callback for role or custom checks. It receives the full Auth `user`, with every field from your Auth Definition, and the Auth `session`. Use `hasRole()` from `vite-hub/auth` for role checks:

```ts [server/forms/art.ts] fragment
import { hasRole } from 'vite-hub/auth'
import { defineForm } from 'vite-hub/forms'

export default defineForm({
  schema: ArtSchema,
  authorize: ({ user }) => hasRole(user, 'admin'),
})
```

The callback also runs for signed-out callers with `user` and `session` set to `null`, so one form can accept guests and members. Returning `false` answers `403`, or `401` when signed out. Returning a `Response` sends it as is. Refused requests use no rate budget. Stored submissions keep only `id`, `name`, and `email` from the user.

To guard every form with one rule, add an [access route](/docs/auth/server-api#authorize-access-routes) in `server/auth.ts`. New forms get the same rule automatically:

```ts [server/auth.ts] fragment
access: { routes: [{ route: '/_vitehub/forms/**', role: 'admin' }] },
```

### Share options

Export shared options with `as const` so `true` and `false` keep their literal types, then spread them into `defineForm()`:

```ts [server/utils/forms.ts] fragment
export const adminForm = { authorize: true, rateLimit: false, maxBytes: 256 * 1024 } as const
```

```ts [server/forms/art.ts] fragment
import { defineForm } from 'vite-hub/forms'
import { adminForm } from '../utils/forms'

export default defineForm({
  ...adminForm,
  schema: ArtSchema,
  store: false,
  onSubmit: async ({ data }) => { /* save the draft */ },
})
```

Write `store: false` inline inside `defineForm({ ... })` after any spread. The build scans each form file statically to decide whether the app needs a Database and does not follow spreads.

## The request

The route accepts `application/json`, `application/x-www-form-urlencoded`, and `multipart/form-data`. Multipart bodies accept text fields only; a file upload answers `400`.

For form-encoded and multipart bodies, Forms decodes text fields to the types `formFields()` reads before validation: numbers, booleans, and numeric choices. JSON keeps its input types. Schema output must be JSON data: plain objects, arrays, strings, finite numbers, booleans, or `null`. Transforms returning `Date`, `Map`, `bigint`, `undefined`, or cycles answer `400` before `onSubmit`, email, or storage.

Two reserved fields are stripped before validation:

- `_page`: the app path of the form. Defaults to the same-origin `Referer`, capped at 2,000 characters.
- `_anchor`: `{ selector, exact, prefix, suffix }` as an object in JSON or a JSON string in form data. It matches a [Comments](/docs/comments) text anchor, so `resolveAnchor({ kind: 'text', ...anchor })` from `@vite-hub/comments/client` finds the text again.

| Status | When |
| --- | --- |
| `201 { id }` | JSON response: stored, or finished with `store: false`. |
| `202 { ok: true }` | JSON response: honeypot field was filled. |
| `303` | Redirect for a URL-encoded or multipart form whose `Accept` includes `text/html`. Goes to `page` or `/` with `?form=<name>.sent` on success or filled honeypot, or `?form=<name>.error` on failures after method, content-type, and origin checks. |
| `400` | Invalid JSON or form body, non-UUID `Idempotency-Key`, or schema/JSON failure with `{ message, issues }`. Each issue has `message` and `path`. |
| `401`, `403` | `authorize` returned `false`. A disallowed `Origin` always answers `403` JSON; requests without `Origin` pass. A `Response` from `authorize` or `onSubmit` is sent as is, also to HTML forms. |
| `404` | No form matches `<name>`. |
| `405` | Method is not `POST`. Always JSON, with `Allow: POST`. |
| `409` | The store holds a pending reservation for `Idempotency-Key`. Retry shortly. |
| `413`, `415`, `429` | Body over `maxBytes`, unsupported `Content-Type` as JSON, or over rate limit with `Retry-After` seconds. |
| `422` | `Idempotency-Key` belongs to a stored submission with different values or another form. |
| `500`, `502`, `503` | Store diagnostic `{ code, message, fix }` or unhandled `onSubmit` error; email send failure with `store: false`; or missing store or email service. |

See [Limits](/docs/forms/limits-and-errors#limits) for caps, rate-limit scoping, and proxies.

### Retries

`submitForm()`, `useFormAction()`, `AutoForm`, and `useFormSubmit()` send a UUID in `Idempotency-Key` and reuse it when retrying the same values. The route saves the message with that key as its `id`. Once stored, a retry returns the same `201 { id }` without running `onSubmit` or email again. Pass `idempotencyKey` to `submitForm()` to pick your own key.

With both a store and `onSubmit`, the store reserves the key before `onSubmit` runs, even across servers sharing one store. Retries get `409` until the write commits. If `onSubmit` returns a `Response` or throws, Forms releases the reservation without storing. If the commit write fails after `onSubmit`, the store tries to release the reservation; if cleanup succeeds, a retry stores the submission and runs `onSubmit` again, and if cleanup fails or the server stops mid-flight, retries keep getting `409`. Pending reservations stay out of the inbox. Forms with `store: false` do not reserve keys or deduplicate retries.

## The inbox

Stored messages live in `vitehub_form_submissions` with `id`, `form`, `data`, `page`, `anchor`, `user`, `status` as `open`, `done`, or `spam`, `createdAt`, and `updatedAt`. Schema changes need no migration.

The `forms.list`, `forms.get`, and `forms.mark` operations back the Console, `vitehub forms`, and MCP. Console access to the Forms section decides who may call them.

In server code, call `installedForms()` from `vite-hub/forms/runtime`. It returns `{ names, inbox }` or `undefined`. Each `inbox` method (`list`, `get`, `setStatus`) returns `[error, data]` and runs no access checks, so never expose it on a public route:

```ts [server/utils/open-messages.ts] fragment
import { installedForms } from 'vite-hub/forms/runtime'

export async function openMessages() {
  const [error, messages] = await installedForms()!.inbox.list({ form: 'contact', status: 'open' })
  if (error) throw error
  return messages
}
```

## One schema on every surface

One flat schema draws a web form, an MCP elicitation, and a Slack or Teams modal. `formFields(form)` reads text, number, integer, boolean, and choice fields from a Valibot object or any Standard Schema with a Standard JSON Schema, such as Zod. Every surface validates with `checkForm()`, producing the same field errors everywhere.

| Surface | Draw | Validate |
| --- | --- | --- |
| Web form | `AutoForm` or `<form>` with [`useFormAction()`](/docs/forms/vue) | Form route |
| MCP elicitation | `toElicitation(form, { message })` | `readElicitation(form, result)` |
| Slack modal, Teams dialog | `toChatModal(form, { callbackId, title })` | `readChatModal(form, event.values)`, then `chatModalErrors(error, form)` |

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

`toChatModal()` returns a Chat SDK modal with each input `id` set to the field name, which Slack uses as `block_id`. Booleans render as Yes or No choices. Open it with `event.openModal()`, validate in `bot.onModalSubmit()` with `readChatModal()`, and return `chatModalErrors(error, form)` on error. Pass the form so whole-form errors show under the first input:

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

Drawing a nested object, list, union of types, or non-object root throws [`FORMS_FIELD_NOT_DRAWABLE`](/docs/forms/diagnostics/forms_field_not_drawable). MCP elicitations also reject numeric choices because MCP options are strings.

## `guardRequest()`

Use `guardRequest()` from `@vite-hub/forms/guard` on other public `POST` routes. It runs method, content type, origin, `maxBytes`, `check`, rate limit, body parse, and honeypot checks in order. It returns `[response, undefined]` when stopped, or `[undefined, { body, page, anchor, html }]`:

```ts fragment
import { guardRequest } from '@vite-hub/forms/guard'

const [stopped, guarded] = await guardRequest(request, {
  key: 'votes',
  rateLimit: { limit: 10, window: '1h' },
  check: async request => await signedIn(request) ? undefined : { status: 401, message: 'Sign in to vote.' },
}, { rateLimit: countRequests })
if (stopped) return stopped
guarded.body
```

`check` runs after origin and `maxBytes` and before rate limiting and body parsing. It receives a request copy with the bounded body and returns `{ status, message }` or a `Response` to stop the request.

`guardRequest()` counts requests only when you pass `{ rateLimit }` in the third argument: `(request, key, policy) => Promise<{ allowed, retryAfter? }>`. Without it, `rateLimit` does nothing. The Forms route passes its own.
