---
title: Email
layout: landing
navigation.title: Overview
description: Send email from your server through Resend or Cloudflare, and write messages as Markdown or Vue templates.
navigation.order: 1
icon: i-lucide-mail
---

::product-hero{headline="Send transactional email from routes with templates." tagline="Call `email.send()` with Markdown or Vue templates. Set Resend, SMTP, or Cloudflare Email in config." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="email"}
::

::code-tree{feature="email"}
```ts [server/api/welcome.post.ts]
import { defineEventHandler } from 'h3'
import { email } from 'vite-hub/email'

export default defineEventHandler(async () => {
  // Render server/emails/welcome.md. TypeScript checks `data` against the template.
  const [error, sent] = await email.send({
    template: 'welcome',
    data: { user: { name: 'Ada' } },
    from: 'verified-sender@example.com',
    to: 'ada@example.com',
  })
  if (error) throw error
  return sent
})
```

```md [server/emails/welcome.md]
---
subject: Welcome, {{ data.user.name }}
---

# Welcome {{ data.user.name }}

Your workspace is ready.
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    // Resend sends the email
    email: {
      driver: 'resend',
      // The server reads the key when it sends
      options: {
        apiKey: env({
          secret: true,
          source: env.source('RESEND_API_KEY'),
        }),
      },
    },
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'

export default defineConfig({
  plugins: [vitehub({
    host: 'node',
    // Resend sends the email
    email: {
      driver: 'resend',
      // The server reads the key when it sends
      options: {
        apiKey: env({
          secret: true,
          source: env.source('RESEND_API_KEY'),
        }),
      },
    },
  }), nitro()],
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({
    host: 'node',
    // Resend sends the email
    email: {
      driver: 'resend',
      // The server reads the key when it sends
      options: {
        apiKey: env({
          secret: true,
          source: env.source('RESEND_API_KEY'),
        }),
      },
    },
  })],
})
```
:::

```ts [test/welcome.test.ts]
import { expect, it } from 'vitest'
import { createTestEmail } from 'vite-hub/email/test'

// Check an email without sending it
it('sends the welcome email', async () => {
  const mail = createTestEmail()
  await mail.send({
    from: 'hello@example.com',
    to: 'you@example.com',
    subject: 'Welcome',
    text: 'Hello',
  })
  expect(mail.messages[0]?.subject).toBe('Welcome')
})
```
::

## Pick it when

Pick Email for outbound messages. Use Queue to retry or delay sends, or Channels for two-way chat.

::product-features
  :::product-feature-item{title="Write typed email templates" icon="i-lucide-file-code-2" to="/docs/email/server-api#send-a-template"}
  Files in `server/emails` render HTML and text. TypeScript checks `data` in `email.send({ template, data })`.
  :::

  :::product-feature-item{title="Set a provider per host" icon="i-lucide-server" to="/docs/email/configure#start-with-email-true"}
  Cloudflare defaults to Cloudflare Email with a Worker binding. Other builds require `email.driver`, such as Resend or Node-only SMTP.
  :::

  :::product-feature-item{title="Capture dev sends and test" icon="i-lucide-inbox" to="/docs/email/hosts#development-outbox"}
  Dev sends stay in an in-memory outbox unless `remote: true`. Install `@vite-hub/email` to use `createTestEmail()` in tests.
  :::

  :::product-feature-item{title="Handle errors without retries" icon="i-lucide-circle-alert" to="/docs/email/limits-and-errors#handle-delivery-errors"}
  Delivery failures return `[error, sent]` with `EMAIL_*` codes. Config errors throw. Email never retries.
  :::
::

## Next

- [Send your first email](/docs/email/get-started)
- [Read the Email server API](/docs/email/server-api)
- [Check Email hosts](/docs/email/hosts)

::agent-only{skill="email"}
Use Email for outbound transactional messages. Email keeps delivery behind a provider-neutral driver and supports Markdown and Vue templates with a text fallback.

Keep recipients, sender identity, and delivery authorization in application policy. Use test capture or a local driver before sending to real recipients.

Prove rendered HTML and text output, a rejected address, and the provider response. Do not claim delivery from a queued request alone.
::
