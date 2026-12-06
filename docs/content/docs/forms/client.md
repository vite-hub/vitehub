---
title: Send a form from any client
description: Post a plain HTML form, call submitForm() from any JavaScript client, send requests with curl, and attach page anchors.
navigation.title: Client
navigation.order: 11
navigation.kind: Guides
icon: i-lucide-send
---

Post to a form route from plain HTML, React, Svelte, vanilla TypeScript, or `curl` without Vue.

## Post a plain HTML form

Point a `<form>` at `POST /_vitehub/forms/<name>` and include a hidden `website` input for the default honeypot:

```html [index.html]
<form method="post" action="/_vitehub/forms/contact">
  <label>
    Email
    <input type="email" name="email" required />
  </label>
  <label>
    Message
    <textarea name="message" required></textarea>
  </label>
  <input
    name="website"
    tabindex="-1"
    autocomplete="off"
    aria-hidden="true"
    style="position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden"
  />
  <button type="submit">Send</button>
</form>
```

When a URL-encoded or multipart form sends `Accept: text/html`, the route answers `303` back to `_page` (or the same-origin `Referer`, or `/`) with `?form=contact.sent` on success or filled honeypot, or `?form=contact.error` on failure. Read the `form` query parameter when the page loads to show a status banner:

```ts [app/lib/form-status.ts]
export function readFormStatus(name: string): 'sent' | 'error' | null {
  const status = new URLSearchParams(window.location.search).get('form')
  if (status === `${name}.sent`) return 'sent'
  if (status === `${name}.error`) return 'error'
  return null
}
```

## `submitForm()`

Call `submitForm(name, values, options?)` from `vite-hub/forms/client` in any JavaScript client. It returns `[error, data]`:

```ts [app/lib/contact.ts]
import { fieldErrors, submitForm } from 'vite-hub/forms/client'

export async function sendContact(email: string, message: string) {
  const [error, data] = await submitForm('contact', { email, message })
  if (error) return {
    ok: false as const,
    fields: fieldErrors(error),
    formIssues: error.issues.filter(issue => issue.path.length === 0).map(issue => issue.message),
    message: error.message,
  }
  return { ok: true as const, id: typeof data.id === 'string' ? data.id : undefined }
}
```

`data` holds the JSON object of the answer: the `id`, and the fields of the object that [`onSubmit`](/docs/forms/configure#send-data-back-to-the-page) returned. Pass the type of the Definition to infer optional hook fields, such as `submitForm<typeof scan>('scan', values)`. For custom responses, check the field types before use. Only a string `id` is a receipt.

Pass a plain object to send `application/json`, or pass `FormData` to send `application/x-www-form-urlencoded`, which the server decodes to the schema types. Retries with the same values reuse the same `Idempotency-Key`. See [Retries](/docs/forms/server-api#retries).

### Options

| Option | Type | Default | Purpose |
| --- | --- | --- | --- |
| `url` | `string` | `formRoute(name, base)` | Full or relative route URL to post to. |
| `base` | `string` | `'/'` | App base path when not mounted at root. |
| `page` | `string` | Current browser path and search | Sent as `_page`. |
| `anchor` | `FormAnchor` | none | Selected page text, sent as `_anchor`. |
| `fetch` | `typeof fetch` | Global `fetch` | Custom fetch function. |
| `signal` | `AbortSignal` | none | Abort signal for the request. |
| `idempotencyKey` | `string` | Auto-generated UUID | Explicit UUID sent in the `Idempotency-Key` header. |

### Read errors

On failure, `submitForm()` returns a `FormSubmitError` with `error.code`, `error.status`, `error.issues`, `error.message`, and `error.fix`:

- `error.code` is [`FORMS_SUBMIT_INVALID`](/docs/forms/diagnostics/forms_submit_invalid) for any HTTP `400`, even without field issues. [`FORMS_SUBMIT_FAILED`](/docs/forms/diagnostics/forms_submit_failed) covers other failures, including redirects (which `submitForm()` does not follow).
- `error.status` is the HTTP status code, or `0` if the request got no answer or the browser hid a redirect's status.
- `fieldErrors(error)` maps dot-joined field paths (such as `email` or `address.city`) to their first message. Read whole-form issues from `error.issues` where `path` is empty. Keep `error.message` for failures without issues, such as a malformed `Idempotency-Key`.

```ts [app/lib/handle-contact.ts]
import { fieldErrors, submitForm } from 'vite-hub/forms/client'

export async function submitWithErrors(form: HTMLFormElement) {
  const [error, data] = await submitForm('contact', new FormData(form))
  if (!error) return { id: typeof data.id === 'string' ? data.id : undefined }

  return {
    status: error.status,
    fields: fieldErrors(error),
    formIssues: error.issues.filter(issue => issue.path.length === 0).map(issue => issue.message),
    message: error.message,
  }
}
```

## Call the route yourself

Send a `POST` request directly with `curl` or any HTTP client. Add a UUID in `Idempotency-Key` so retries of the same message do not create duplicates:

```bash [commands/send]
curl -X POST http://localhost:3000/_vitehub/forms/contact \
  -H 'content-type: application/json' \
  -H 'idempotency-key: 550e8400-e29b-41d4-a716-446655440000' \
  -d '{"email":"ada@example.com","message":"I want to build a shop."}'
```

See [Responses](/docs/forms/server-api#responses) for every status code and [Retries](/docs/forms/server-api#retries) for idempotency rules.

## Send the page and the selected text

The route strips two reserved fields before validation:

- `_page`: the app path where the form lives. Defaults to the same-origin `Referer` header.
- `_anchor`: `{ selector, exact, prefix, suffix }` as an object in JSON or a JSON string in form data.

Pass `anchor` to `submitForm()` to attach the selected page text:

```ts [app/lib/report-text.ts]
import { submitForm } from 'vite-hub/forms/client'

export async function reportTypo(message: string) {
  return await submitForm(
    'feedback',
    { message },
    {
      page: '/docs/forms/client',
      anchor: {
        selector: 'main p:nth-of-type(1)',
        exact: 'Post to a form route',
        prefix: '',
        suffix: ' from plain HTML',
      },
    },
  )
}
```

To locate the stored anchor on a page later, see [Find the text a sender pointed at](/docs/forms/inbox#find-the-text-a-sender-pointed-at).
