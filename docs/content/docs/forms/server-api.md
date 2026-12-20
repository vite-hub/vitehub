---
title: Forms server API
description: Reference for defineForm(), the form route, responses, retries, the inbox API, schema functions, and guardRequest().
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

Check the exact signatures, options, HTTP responses, retry rules, and return shapes of `@vite-hub/forms`.

## Public imports

| Import path | Exports |
| --- | --- |
| `vite-hub/forms` | `defineForm()`, `handleFormRequest()`, `createFormsInbox()`, `createMemoryFormsStore()`, `formFields()`, `checkForm()`, `fieldErrors()`, `toElicitation()`, `readElicitation()`, `toChatModal()`, `readChatModal()`, `chatModalErrors()` |
| `vite-hub/forms/vue` | `AutoForm`, `FormHoneypot`, `useFormAction()`, `describeFormFields()`, `submitForm()`, `fieldErrors()`, `formRoute()` |
| `vite-hub/forms/client` | `submitForm()`, `fieldErrors()`, `formRoute()` |
| `vite-hub/forms/formisch` | `useFormSubmit()` |
| `vite-hub/forms/runtime` | `installedForms()`, `createFormsHandler()` |
| `@vite-hub/forms/guard` | `guardRequest()` |
| `vite-hub/forms/database` | `formsSchema`, `formsTables`, `formsTableNames`, `createDrizzleFormsStore()` |
| `vite-hub/forms/operations` | `formsOperations` |

## `defineForm()`

Default-export `defineForm()` from `server/forms/<name>.ts` (see [Define the form](/docs/forms/get-started#define-the-form)).

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `schema` | `StandardSchemaV1` | required | Standard Schema with JSON output. [Write the schema](/docs/forms/configure#write-the-schema) |
| `authorize` | `true \| ((context: FormAuthorizeContext) => boolean \| Response \| Promise<boolean \| Response>)` | anyone | Requires Auth sign-in or runs a per-request access check. [Require sign-in](/docs/forms/protect#require-sign-in) |
| `rateLimit` | `{ limit: number, window: string } \| boolean` | `{ limit: 5, window: '1m' }` | Per-address fixed-window limit; `true` keeps the default and `false` disables it. [Limit messages per address](/docs/forms/protect#limit-messages-per-address) |
| `honeypot` | `string \| boolean` | `'website'` | Hidden trap field that returns a fake success when filled; `true` keeps the default and `false` disables it. [Catch bots with the honeypot](/docs/forms/protect#catch-bots-with-the-honeypot) |
| `maxBytes` | `number` | `65536` | Largest accepted body in bytes, whole number `1024` or more. [Raise the body size](/docs/forms/protect#raise-the-body-size) |
| `origins` | `readonly string[]` | app origin | Extra origins allowed to post an HTML `<form>`. [Accept posts from another site](/docs/forms/protect#accept-posts-from-another-site) |
| `store` | `boolean` | `true` | Stores submissions in the Database; `false` requires `notify` or `onSubmit`. [Store messages](/docs/forms/configure#store-messages) |
| `notify.email` | `{ to: string \| readonly string[], from?: string, subject?: string \| ((data) => string), replyTo?: keyof TData }` | none | Sends an email alert for each submission. [Send an email for each message](/docs/forms/configure#send-an-email-for-each-message) |
| `onSubmit` | `(submission: FormSubmission<TData>, context: { request: Request }) => void \| Response \| JSON object`, or a promise of that result | none | Runs after validation, after the store reserves the submission, and before storage. A returned `Response` skips storage. A returned JSON object goes to the client next to the `id`. [Run code on each submit](/docs/forms/configure#run-code-on-each-submit) |

### `authorize` context

Signed-in callers get the full [Auth](/docs/auth) user and session. The stored submission keeps only the user's `id`, `name`, and `email`.

| Property | Type | When signed out |
| --- | --- | --- |
| `request` | `Request` | Request copy with the bounded body. |
| `user` | `FormAuthUser \| null` | `null` |
| `session` | `FormAuthSession \| null` | `null` |

| Return value | Result |
| --- | --- |
| `true` | Allows the request. |
| `false` | Answers `403` when signed in, or `401` when signed out. |
| `Response` | Sends that `Response` as is, also to HTML forms. |

### `onSubmit` arguments

`onSubmit` receives `(submission, { request })`, where `request` is the incoming `Request` and `submission` is a `FormSubmission`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `string` | Submission UUID, taken from `Idempotency-Key` when sent. |
| `form` | `string` | Form name from `server/forms/<name>.ts`. |
| `data` | `StandardSchemaV1.InferOutput<TSchema>` | Validated JSON output of `schema`. |
| `page` | `string \| null` | App path of the form, or `null`. |
| `anchor` | `FormAnchor \| null` | Selected text `{ selector, exact, prefix, suffix }`, or `null`. |
| `user` | `FormUser \| null` | Signed-in sender `{ id: string, name?: string, email?: string }`, or `null`. |
| `status` | `'open' \| 'done' \| 'spam'` | Triage status (`'open'` when created). |
| `createdAt` | `number` | Creation time in milliseconds since the epoch. |
| `updatedAt` | `number` | Last update time in milliseconds since the epoch. |

## The form route

Each file at `server/forms/<name>.ts` mounts `POST <base>_vitehub/forms/<name>`.

- Accepted content types: `application/json`, `application/x-www-form-urlencoded`, and `multipart/form-data`.
- Multipart bodies accept text fields only; file uploads return `400`.
- For URL-encoded and multipart bodies, Forms coerces text fields discovered by `formFields()` (numbers, booleans, numeric choices) before validation. JSON keeps its native types.
- Forms strips two reserved fields before validation: `_page` (defaults to same-origin `Referer`, max 2,000 characters) and `_anchor` (`{ selector, exact, prefix, suffix }` as a JSON object or JSON string).

### Responses

Method, content-type, and origin checks run before HTML redirects apply. A `Response` returned by `authorize` or `onSubmit` goes straight to the caller. Native browser forms follow redirects. `submitForm()` does not follow them or report success.

| Status | Body or headers | When |
| --- | --- | --- |
| `201` | `{ id }`, plus fields returned by `onSubmit` | JSON response: stored, or finished with `store: false`. Replaying a stored `Idempotency-Key` for the same form and values answers `{ id }` only, without running `onSubmit` or `notify.email` again. |
| `202` | `{ ok: true }` | JSON response: honeypot field held a non-empty string. Nothing stored. |
| `303` | `Location` header | Redirect for a URL-encoded or multipart form whose `Accept` includes `text/html`. Targets `page` or `/` with `?form=<name>.sent` on success or filled honeypot, or `?form=<name>.error` on later failures. |
| `400` | `{ message }` or `{ message, issues }` | Invalid JSON or form body, multipart file upload, non-UUID `Idempotency-Key`, or schema or JSON failure with `issues` (`{ message, path }`). |
| `401` | `{ message }` | The caller is signed out and `authorize` is `true` or its callback returned `false`. |
| `403` | `{ message }` | `authorize` returned `false` for a signed-in caller, or `Origin` is outside the app origin and `origins` (always JSON; requests without `Origin` pass). |
| `404` | `{ message }` | No form matches `<name>`. |
| `405` | `{ message }`, `Allow: POST` | Method is not `POST`. Always JSON. |
| `409` | `{ message }` | Pending reservation for `Idempotency-Key` until commit or release. Retry shortly. |
| `413` | `{ message }` | Body exceeds `maxBytes`. |
| `415` | `{ message }` | Unsupported `Content-Type`. Always JSON. |
| `422` | `{ message }` | `Idempotency-Key` belongs to a stored submission with different values or another form. |
| `429` | `{ message }`, `Retry-After` | Over `rateLimit`. `Retry-After` is in seconds. |
| `500` | `{ code, message, fix }` | Store diagnostic. |
| `502` | `{ message }` | Email delivery failed on a `store: false` form. |
| `503` | `{ message }` | Missing store service, or missing email service on a `store: false` form. |

See [Limits](/docs/forms/limits-and-errors#limits) for body size, metadata caps, and rate-limit defaults.

#### Errors thrown by `onSubmit`

For requests that accept JSON, such as `submitForm()`, a thrown error in `onSubmit` answers like any server route:

- `new HTTPError({ status: 400, message })` answers with that status and message.
- A ViteHub error answers with its status and `code`, such as `409` for `WORKSPACE_CONFLICT` on a Content save race.
- Any other error answers `500` and hides its message.

For form posts that accept HTML, the framework handles thrown errors and may return `500` for a ViteHub conflict.

To show a field error, return `Response.json({ message, issues: [{ message, path: ['title'] }] }, { status: 400 })`.

### Retries

Send a UUID in `Idempotency-Key` to retry safely. The route saves it as `submission.id`, compares validated JSON ignoring object key order, and answers per [Responses](#responses).

`submitForm()` sends `idempotencyKey` when given, reuses the key cached from the last failed attempt to that URL, or generates a UUID with `crypto.randomUUID()` when available. `useFormAction()`, `AutoForm`, and `useFormSubmit()` call it. That in-memory cache matches the exact serialized body per URL, including `_page`, `_anchor`, and field or key order, not the server's JSON comparison. A success, a different body, a concurrent first send, or a reload uses a new key. Keep a UUID per submission and pass `idempotencyKey` to `submitForm()`, `useFormAction()`, or `useFormSubmit()`, or send `Idempotency-Key`, to retry across those cases.

With a store and `onSubmit`, Forms reserves the submission first, with or without a key, so reservation failures precede `onSubmit`. Keyed reservations hold across servers sharing one store and stay out of the inbox. If `onSubmit` returns a `Response` or throws, the store releases the reservation without storing or emailing, so retries run again.

With storage enabled, Forms sends `notify.email` after saving the submission. If commit fails after `onSubmit`, Forms has not sent email yet and the store tries to release the reservation. Successful cleanup lets a retry rerun `onSubmit`, store the message, and send `notify.email`. Failed cleanup or a mid-flight crash leaves the reservation pending and retries get `409`. `store: false` skips reservations and deduplication, so every retry can rerun `onSubmit` and send `notify.email` again.

## Inbox

`installedForms()` from `vite-hub/forms/runtime` returns `{ names: string[], inbox: FormsInbox } | undefined`. See [Read the Forms inbox](/docs/forms/inbox) for usage examples.

| Method | Return type | Error codes |
| --- | --- | --- |
| `list(options?)` | `Promise<[Error, undefined] \| [undefined, FormSubmission[]]>` | `FORMS_DATABASE_MISSING`, `FORMS_TABLES_MISSING`, `FORMS_R0001` |
| `get(id)` | `Promise<[Error, undefined] \| [undefined, FormSubmission]>` | `FORMS_DATABASE_MISSING`, `FORMS_TABLES_MISSING`, `FORMS_R0001`, `FORMS_R0002` |
| `setStatus(id, status)` | `Promise<[Error, undefined] \| [undefined, FormSubmission]>` | `FORMS_SUBMISSION_STATUS_INVALID`, `FORMS_DATABASE_MISSING`, `FORMS_TABLES_MISSING`, `FORMS_R0001`, `FORMS_R0002` |

`ListFormSubmissionsOptions`:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `form` | `string` | all forms | Filter to one form name. |
| `status` | `'open' \| 'done' \| 'spam'` | all statuses | Filter to one status. |
| `limit` | `number` | `100` | Page size from `1` to `500`. |
| `before` | `{ createdAt: number, id: string }` | none | Cursor from the last submission of the previous page (newest first). |

## Schema functions

Import these functions from `vite-hub/forms`. Each accepts a `FormDefinition` or a Standard Schema (`FormSource`). See [One schema in MCP and chat](/docs/forms/mcp-and-chat) for examples.

| Function | Signature |
| --- | --- |
| `formFields` | `(source: FormSource) => FormField[]` |
| `checkForm` | `(source: FormSource<TSchema>, values: unknown) => Promise<[FormSubmitError, undefined] \| [undefined, TOutput]>` |
| `toElicitation` | `(source: FormSource, options: { message: string }) => FormElicitation` |
| `readElicitation` | `(source: FormSource<TSchema>, result: ElicitationResult) => Promise<[FormSubmitError, undefined] \| [undefined, { action: 'accept', data: TOutput } \| { action: 'decline' \| 'cancel' }]>` |
| `toChatModal` | `(source: FormSource, options: ChatModalOptions) => FormChatModal` |
| `readChatModal` | `(source: FormSource<TSchema>, values: Record<string, string \| undefined>) => Promise<[FormSubmitError, undefined] \| [undefined, TOutput]>` |
| `chatModalErrors` | `(error: FormSubmitError, source?: FormSource) => { action: 'errors', errors: Record<string, string> }` |

## `guardRequest()`

`guardRequest(request, options, services?)` from `@vite-hub/forms/guard` returns `Promise<[Response, undefined] | [undefined, GuardedRequest]>`. See [Guard another route](/docs/forms/protect#guard-another-route) for an example.

`GuardRequestOptions`:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `key` | `string` | required | Rate-limit key prefix for this route, such as `'votes'`. |
| `origins` | `readonly string[]` | app origin | Extra origins allowed to post. |
| `name` | `string` | none | Name used in HTML redirects (`?form=<name>.sent` or `?form=<name>.error`). |
| `honeypot` | `string \| false` | `'website'` | Hidden trap field name; `false` disables it. |
| `maxBytes` | `number` | `65536` | Largest accepted body in bytes. |
| `rateLimit` | `{ limit: number, window: string } \| false` | `{ limit: 5, window: '1m' }` | Per-address fixed-window policy; `false` disables it. |
| `check` | `(request: Request) => GuardRefusal \| undefined \| Promise<GuardRefusal \| undefined>` | none | Access check that runs after origin and `maxBytes` and before rate limit and body parse, with a copy of the bounded request; returns `{ status, message }` or a `Response` to stop. |

`GuardedRequest`:

| Property | Type | Description |
| --- | --- | --- |
| `body` | `Record<string, unknown>` | Parsed fields without `_page`, `_anchor`, and the honeypot field. |
| `page` | `string \| null` | App path from `_page` or same-origin `Referer`. |
| `anchor` | `FormAnchor \| null` | Parsed `_anchor`, or `null`. |
| `html` | `boolean` | `true` when the request is a form post whose `Accept` header includes `text/html`. |

`guardRequest()` counts requests only when you pass `{ rateLimit }` in the third argument: `(request, key, policy) => Promise<{ allowed: boolean, retryAfter?: number }>`. Without that third argument, `rateLimit` does nothing.
