---
title: Forms
layout: landing
navigation.title: Overview
description: Define a form with a schema. ViteHub validates submissions, blocks spam, stores messages in an inbox, and sends email alerts.
navigation.order: 1
icon: i-lucide-inbox
---

::product-hero{headline="Validate visitor forms, block spam, and store messages." tagline="Define a form with a Standard Schema in `server/forms`. ViteHub validates each submission, blocks spam, stores it in an inbox, and sends email." hosts="Node, Docker, Cloudflare, Vercel, Netlify"}
  :landing-demo{name="forms"}
::

::code-tree
```ts [shared/schemas.ts] fragment
import * as v from 'valibot'

export const ContactSchema = v.object({
  email: v.pipe(v.string(), v.email()),
  message: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(5000)),
})
```

```ts [server/forms/contact.ts] fragment
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

// Registers POST /_vitehub/forms/contact
export default defineForm({
  schema: ContactSchema,
  notify: { email: { to: 'you@example.com', replyTo: 'email' } },
})
```

```vue [app/components/ContactForm.vue] fragment
<script setup lang="ts">
import { AutoForm } from 'vite-hub/forms/vue'
import { ContactSchema } from '../../shared/schemas'
</script>

<!-- Labels, controls, errors, and honeypot from one schema -->
<template>
  <AutoForm name="contact" :schema="ContactSchema" />
</template>
```

```bash [terminal]
# Read and close messages from the CLI
vitehub forms list --status open
vitehub forms mark 3f2c... done
```
::

## Pick it when

### Forms or Comments

Use [Comments](/docs/comments) for public or team threads pinned to a page. Use Forms for private submissions sent to you or handled by your server.

## What you get

::product-features
  :::product-feature-item{title="Spam guard by default" icon="i-lucide-shield" to="/docs/forms/protect#the-checks-in-order"}
  The default guard checks method, content type, origin, body size, and the honeypot field. It limits each address to five messages per minute. Counts live in the Database, or in memory without one.
  :::

  :::product-feature-item{title="Standard Schema validation" icon="i-lucide-check-circle" to="/docs/forms/configure#write-the-schema"}
  Validate submissions with Valibot, Zod, or ArkType, and return field errors on bad input.
  :::

  :::product-feature-item{title="Access control" icon="i-lucide-lock" to="/docs/forms/protect#require-sign-in"}
  Accept public messages, require Auth sign-in with `authorize: true`, or check roles with a callback.
  :::

  :::product-feature-item{title="Inbox and email alerts" icon="i-lucide-inbox" to="/docs/forms/inbox"}
  Store submissions in `vitehub_form_submissions`, browse them in the Console, mark them from the CLI, and send email alerts. Forms needs Database unless you set `store: false`.
  :::

  :::product-feature-item{title="One schema, every surface" icon="i-lucide-panels-top-left" to="/docs/forms/mcp-and-chat"}
  Draw web forms in Vue, MCP elicitations, and Slack or Teams modals from the same schema.
  :::

  :::product-feature-item{title="Custom server hooks" icon="i-lucide-code" to="/docs/forms/configure#run-code-on-each-submit"}
  Run `onSubmit` after validation to reject requests or call another service. With storage on, helpers send an `Idempotency-Key` to prevent duplicate submissions on retry.
  :::
::

## Next

::card-group
:::card{title="Get started" icon="i-lucide-rocket" to="/docs/forms/get-started"}
Add a contact form, send a test message, and read it in the CLI.
:::

:::card{title="Protect" icon="i-lucide-shield-check" to="/docs/forms/protect"}
Require sign-in, check roles, tune rate limits, and set allowed origins.
:::

:::card{title="Inbox" icon="i-lucide-mail-open" to="/docs/forms/inbox"}
Browse messages in the Console. Change their status from the CLI, MCP, or server code.
:::

:::card{title="Vue" icon="i-lucide-panels-top-left" to="/docs/forms/vue"}
Draw forms with `AutoForm`, wire custom markup, or connect Formisch.
:::

:::card{title="Client" icon="i-lucide-send" to="/docs/forms/client"}
Post plain HTML forms or send values from any JavaScript client with `submitForm()`.
:::

:::card{title="Server API" icon="i-lucide-code-2" to="/docs/forms/server-api"}
Check the contract for `defineForm()`, routes, retries, inbox, and `guardRequest()`.
:::
::
