---
title: Configure a form
description: Name form files, write schemas, choose storage, send email alerts, run onSubmit hooks, and share options across forms.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

Set how each form file validates input, stores messages, sends email alerts, and runs server code on each submit.

## Name the form

Create one file per form at `server/forms/<name>.ts` and default-export [`defineForm()`](/docs/forms/server-api#defineform). Use only lowercase letters, digits, and dashes in `<name>`, such as `contact` or `bug-report`. ViteHub mounts each file at `POST <base>_vitehub/forms/<name>`.

```ts [server/forms/contact.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
})
```

An invalid filename or two files with the same name fails the build with [`FORMS_B0001`](/docs/forms/diagnostics/forms_b0001).

## Write the schema

Pass any Standard Schema to [`schema`](/docs/forms/server-api#defineform), such as Valibot, Zod, or ArkType. Put the schema in a shared file so the server and client validate the same rules:

```ts [shared/schemas.ts]
import * as v from 'valibot'

export const ContactSchema = v.object({
  email: v.pipe(
    v.string(),
    v.trim(),
    v.transform(value => value.toLowerCase()),
    v.email('Enter a valid email.'),
  ),
  message: v.pipe(v.string(), v.trim(), v.minLength(10, 'Write at least 10 characters.'), v.maxLength(5000)),
})
```

The validated output must be JSON data: plain objects, arrays, strings, finite numbers, booleans, or `null`. A transform that returns `Date`, `Map`, `bigint`, `undefined`, or a circular reference answers `400` before `onSubmit`, email, or storage runs.

A form route accepts nested objects and arrays. Keep the schema as a flat object only when you draw it with [`AutoForm`](/docs/forms/vue#autoform), MCP elicitations, or chat modals. See [One schema in MCP and chat](/docs/forms/mcp-and-chat).

## Store messages

A form in `server/forms/` turns on the default Database when `database` is unset. Forms adds the `vitehub_form_submissions` table only when a form stores submissions. Generate and apply the migration after you add your first form that stores submissions:

```bash [commands/migrate]
vitehub database generate
vitehub database migrate
```

With `database: false`, the dev server stores messages in memory, and a production build fails with [`FORMS_B0002`](/docs/forms/diagnostics/forms_b0002) unless every form sets `store: false`.

For production, [apply the migration to the deployed database](/docs/database/migrations#migrate-when-you-deploy). Later form schema changes need no migration because `data`, `anchor`, and `user` store JSON. See [`store`](/docs/forms/server-api#defineform) in the server API reference.

### Skip the store

Set `store: false` when a form should not write to the Database. You must also set `notify` or `onSubmit`, or `defineForm()` throws [`FORMS_C0001`](/docs/forms/diagnostics/forms_c0001).

```ts [server/forms/quote.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  store: false,
  notify: { email: { to: 'sales@example.com', replyTo: 'email' } },
})
```

Forms with `store: false` do not reserve keys or deduplicate retries. See [Retries](/docs/forms/server-api#retries).

Forms stores submissions in the `vitehub_form_submissions` table of the default SQLite or Postgres Database. When every form sets `store: false` inline in `defineForm()`, Forms does not add the table. If the table already exists, the inbox still shows past submissions, and Auth account deletion still removes the user's submissions.

## Send an email for each message

Enable [Email](/docs/email) and set [`notify.email`](/docs/forms/server-api#defineform) to email each submission:

```ts [server/forms/support.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  notify: {
    email: {
      to: 'support@example.com',
      subject: data => `Support message from ${data.email}`,
      replyTo: 'email',
    },
  },
})
```

| Key | Default | Purpose |
| --- | --- | --- |
| `to` | required | One recipient address or a list of addresses. |
| `from` | Email config `from` | Sender address for the notification. |
| `subject` | `New <name> form message` | Static string or `(data) => string`. |
| `replyTo` | none | Schema field that holds the sender's email address. |

The email body starts with `New message from the <name> form.`, a blank line, and one `key: value` line for each field in `data`. When present, it appends `page`, `selected text`, and `user`.

| Form storage | When email delivery fails |
| --- | --- |
| Stored (`store: true`) | Keeps the message in the inbox and logs the error. |
| Unstored (`store: false`) | Answers `502` on send failure, or `503` if Email is not enabled. |

## Run code on each submit

Set [`onSubmit`](/docs/forms/server-api#onsubmit-arguments) to run server code after validation and before storage. When the form stores submissions, the store reserves the submission first, so a missing table or a Database failure answers before `onSubmit` runs. It receives `(submission, { request })`:

```ts [server/forms/report.ts] fragment
import * as v from 'valibot'
import { defineForm } from 'vite-hub/forms'
import { pageExists } from '../utils/pages'

const ReportSchema = v.object({
  target: v.string(),
  reason: v.pipe(v.string(), v.minLength(5)),
})

export default defineForm({
  schema: ReportSchema,
  onSubmit: async ({ data }) => (await pageExists(data.target)) ? undefined : new Response('Not found', { status: 404 }),
})
```

| What `onSubmit` does | Result |
| --- | --- |
| Returns nothing (`undefined`) | Stores the message and sends notifications. |
| Returns a JSON object | Stores the message, sends notifications, and answers `201` with the object next to the `id`. |
| Returns a `Response` | Answers with that `Response` and stores nothing. |
| Throws an error | Stores nothing. See [Errors thrown by `onSubmit`](/docs/forms/server-api#errors-thrown-by-onsubmit) for the response. |

### Send data back to the page

Return a JSON object to tell the page what happened. Convert dates to strings or numbers, and use only JSON values. The route checks the result before storage and notification. The client gets the fields next to the `id`:

```ts [server/forms/scan.ts] fragment
export default defineForm({
  schema: v.object({ url: v.pipe(v.string(), v.url()) }),
  store: false,
  onSubmit: async ({ data }) => ({ status: await queueScan(data.url) }), // 'queued' or 'recent'
})
```

```vue [app/components/ScanForm.vue] fragment
<script setup lang="ts">
import type scan from '../../server/forms/scan'
import { useFormAction } from 'vite-hub/forms/vue'

const { attrs, data } = useFormAction<typeof scan>('scan')
</script>

<template>
  <form v-bind="attrs">
    <input name="url" type="url" required />
    <button>Scan</button>
    <p v-if="data?.status">{{ data.status }}</p>
  </form>
</template>
```

`data.status` takes its type from the return type of `onSubmit`. `submitForm<typeof scan>()` does the same. Check that the field is present: a retry with the same `Idempotency-Key` answers `{ id }` only, and does not run `onSubmit` again. If the hook can return a custom `Response`, the client reads its JSON object as `unknown` fields.

To forward a submission to a webhook from `onSubmit`, see [Forms: a submit](/docs/webhooks/send-events#forms-a-submit).

## Share options between forms

Export shared options from a helper file and spread them into `defineForm()`:

```ts [server/utils/forms.ts]
export const adminForm = {
  authorize: true,
  rateLimit: false,
  maxBytes: 256 * 1024,
} as const
```

```ts [server/forms/art.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'
import { adminForm } from '../utils/forms'

export default defineForm({
  ...adminForm,
  schema: ContactSchema,
  store: false,
  onSubmit: async ({ data }) => {
    console.info('art draft', data.email)
  },
})
```

> [!NOTE]
> Add `as const` to shared option objects so `true` and `false` keep their literal types. Write `store: false` inline inside `defineForm({ ... })` after the spread, because the build scans each form file statically to decide whether the app needs a Database and does not follow spreads.
