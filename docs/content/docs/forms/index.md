---
title: Forms
layout: landing
navigation.title: Overview
description: Let visitors write to you through a contact, feedback, or "report a problem" form, with a spam guard, validation, an inbox, and email.
navigation.order: 1
icon: i-lucide-inbox
---

::product-hero{headline="Validate visitor forms, block spam, and store messages." tagline="Add a Standard Schema in `server/forms` to guard, validate, store, and email messages." hosts="Node, Docker, Cloudflare, Vercel, Netlify"}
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

// One file is one form, at POST /_vitehub/forms/contact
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

<!-- Labels, inputs, errors, and the honeypot from the same schema -->
<template>
  <AutoForm name="contact" :schema="ContactSchema" />
</template>
```

```bash [terminal]
# Read and close messages from the terminal, or in the Console
vitehub forms list --status open
vitehub forms mark 3f2c... done
```
::

## Pick it when

Pick Forms for private messages sent to you. Pick Comments when readers talk with each other on a page.

::product-features
  :::product-feature-item{title="Guard against spam" icon="i-lucide-shield-check" to="/docs/forms/limits-and-errors#limits"}
  Checks `POST`, 64 KB cap, honeypot, and 5/min per peer address. Counts live in memory without Rate Limit KV.
  :::

  :::product-feature-item{title="Share one schema everywhere" icon="i-lucide-file-check" to="/docs/forms/vue#autoform"}
  Validate Valibot, Zod, or ArkType on the server. `<AutoForm>` draws fields from Valibot schemas.
  :::

  :::product-feature-item{title="Store and email submissions" icon="i-lucide-inbox" to="/docs/forms/server-api#the-inbox"}
  Saves for Console and CLI triage, and emails you with `notify`. Builds need Database unless `store: false`.
  :::

  :::product-feature-item{title="Run hooks and safe retries" icon="i-lucide-repeat" to="/docs/forms/server-api#retries"}
  Run `onSubmit` before saving. Helpers send `Idempotency-Key` to stop duplicates when `store` is on.
  :::
::

## Next

- [Build a form](/docs/forms/get-started)
- [Read the Forms API](/docs/forms/server-api)
- [Use Forms in Vue](/docs/forms/vue)
