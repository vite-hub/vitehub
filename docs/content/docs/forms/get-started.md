---
title: Add a contact form
description: Add a contact form to a ViteHub app, send a test message, read it in the CLI or Console, add email alerts, and render it in Vue.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Build a contact form, send a test message, read it in the CLI or Console, add email alerts, and render it in Vue. You need a ViteHub app from [Installation](/docs/getting-started/installation). Run all commands from the app root.

::tutorial-step{title="Install Forms"}
## Install Forms

Install Forms, Valibot, and the Database packages:

```bash pm [commands/install]
pnpm add @vite-hub/forms valibot @vite-hub/database drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
```

::

::tutorial-step{title="Define the form"}
## Define the form

Create `shared/schemas.ts` so the server and Vue component share one schema:

```ts [shared/schemas.ts] fragment
import * as v from 'valibot'

export const ContactSchema = v.object({
  email: v.pipe(v.string(), v.email('Enter a valid email.')),
  message: v.pipe(v.string(), v.trim(), v.minLength(10, 'Tell me a little more.'), v.maxLength(5000)),
})
```

Create `server/forms/contact.ts`. The filename sets the form name and mounts `POST /_vitehub/forms/contact`:

```ts [server/forms/contact.ts] fragment
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({ schema: ContactSchema })
```

A `server/forms/` folder enables the default Database when `database` is unset and adds `vitehub_form_submissions`. Generate and apply the migration:

```bash [commands/migrate]
vitehub database generate
vitehub database migrate
```

With `database: false`, the dev server stores messages in memory, and a build fails with [`FORMS_B0002`](/docs/forms/diagnostics/forms_b0002) unless each form sets `store: false`.

::

::tutorial-step{title="Send a message"}
## Send a message

Start the dev server with `pnpm dev`, then post a test message:

```bash [commands/send]
curl -X POST http://localhost:3000/_vitehub/forms/contact \
  -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","message":"I want to build a shop."}'
```

A valid message answers `201` with `{ "id": "..." }`. An invalid message answers `400` with field issues:

```json [output/invalid.json]
{ "message": "Check the form and try again.", "issues": [{ "message": "Enter a valid email.", "path": ["email"] }] }
```

::

::tutorial-step{title="Read and triage it"}
## Read and triage it

Open **Forms** in the Console, or run the CLI:

```bash [commands/list]
vitehub forms list
```

```txt [output/list.txt]
ID                                    FORM     STATUS  SENT AT                   TEXT
72838d15-a93e-481a-9ede-af489f6fff06  contact  open    2026-11-09T09:21:43.285Z  I want to build a shop.
```

Mark a message `done` or `spam`. Use `vitehub forms get <id>` for every field, and `--json` for JSON output:

```bash [commands/mark]
vitehub forms mark 72838d15-a93e-481a-9ede-af489f6fff06 done
```

::

::tutorial-step{title="Add email alerts"}
## Add email alerts

Enable [Email](/docs/email) and add `notify.email`. Replies go to the sender:

```ts [notify/server/forms/contact.ts] fragment
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  notify: { email: { to: 'you@example.com', replyTo: 'email' } },
})
```

Forms stores the message first. If email delivery fails, the message stays in the inbox and the server logs the error.

::

::tutorial-step{title="Render the form in Vue"}
## Render the form in Vue

Render the form from the same schema with `AutoForm`:

```vue [app/components/ContactForm.vue] fragment
<script setup lang="ts">
import { AutoForm } from 'vite-hub/forms/vue'
import { ContactSchema } from '../../shared/schemas'
</script>

<template>
  <AutoForm name="contact" :schema="ContactSchema" />
</template>
```

See [Vue](/docs/forms/vue) to style `AutoForm` or use custom markup.

::

## Next steps

::card-group
:::card{title="Server API" icon="i-lucide-code" to="/docs/forms/server-api"}
`defineForm()`, `authorize`, `onSubmit`, retries, inbox API, and multi-surface schemas.
:::

:::card{title="Forms in Vue" icon="i-lucide-panels-top-left" to="/docs/forms/vue"}
`AutoForm`, `useFormAction()`, `FormHoneypot`, `useFormSubmit()`, and `submitForm()`.
:::

:::card{title="Limits and errors" icon="i-lucide-circle-alert" to="/docs/forms/limits-and-errors"}
Default limits, proxy rate limiting, and `FORMS_*` codes.
:::
::
