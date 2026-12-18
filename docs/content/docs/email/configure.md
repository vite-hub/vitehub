---
title: Email configuration
description: Configure the Email Vite Integration, select a driver, and connect another provider.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Configure Vite

Email is off until you turn it on:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    email: {
      driver: 'resend',
      options: { apiKey: env({ secret: true, source: env.source('RESEND_API_KEY') }) },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({
    email: {
      driver: 'resend',
      options: { apiKey: env({ secret: true, source: env.source('RESEND_API_KEY') }) },
    },
  })],
})
```
:::
::

| Option | Type | Default | Behavior |
| --- | --- | --- | --- |
| `driver` | `'resend' \| 'posthog' \| 'smtp' \| 'cloudflare' \| 'log' \| './path'` | Required | Picks a built-in Email driver, or a [driver module](#configure-another-provider) that starts with `./` or `../`. `log` prints each message and sends nothing. |
| `options` | `EnvRuntimeConfigOptions` | `{}` | Plain non-secret values and `env()` declarations. The server reads `env()` sources on every send. Plain values and non-secret defaults go into the build output. A default on a secret is rejected. |
| `development` | `{ driver, options? }` | Unset | In `vite dev`, send through this provider and keep the result in the [outbox](/docs/email/hosts#development-outbox). Replaces both `driver` and `options`. |
| `remote` | `boolean` | `false` | `true` makes `vite dev` send real email through the provider. Without either option, a dev send stays in the [development outbox](/docs/email/hosts#development-outbox). Builds ignore it. |
| `outbox` | `false \| { limit?: number }` | `{ limit: 50 }` | Sets up the [development outbox](/docs/email/hosts#development-outbox) in `vite dev`. `false` needs `remote: true`, except with `log`. Never in build output. |

No `email`, or `email: false`, keeps Email off.

## Start with `email: true`

`email: true` works on every host. It picks the default driver of the host:

| Host | `vite dev` | Production build |
| --- | --- | --- |
| `cloudflare` | `cloudflare` | `cloudflare`, with an `EMAIL` `send_email` Worker binding |
| Every other host | `log`, in the [development outbox](/docs/email/hosts#development-outbox) | Fails with [`VITE_HUB_R0089`](/docs/development/diagnostics/vite_hub_r0089) |

Only Cloudflare has an Email provider of its own. On other hosts, set `driver` before you build, such as `driver: 'resend'`, [`driver: 'posthog'`](#send-with-posthog), or [`driver: 'smtp'`](#send-over-smtp). Set `driver: 'log'` to build an app that sends no email.

## Run without a provider

Set `driver: 'log'` when a build has no Email provider, for example a self-hosted copy of your app. It works on every host and in production. `email.send()` prints each message with `console.info` and returns `{ driver: 'log', id }`. It sends nothing. The log keeps the message body, so links in it, such as sign-in links, are in the server log.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

const resend = {
  driver: 'resend' as const,
  options: { apiKey: env({ secret: true, source: env.source('RESEND_API_KEY') }) },
}

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    // Pick the driver when you build. The API key stays a runtime secret.
    email: process.env.EMAIL_PROVIDER === 'resend' ? resend : { driver: 'log' },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'
import { defineConfig } from 'vite'

const resend = {
  driver: 'resend' as const,
  options: { apiKey: env({ secret: true, source: env.source('RESEND_API_KEY') }) },
}

export default defineConfig({
  plugins: [vitehub({ email: process.env.EMAIL_PROVIDER === 'resend' ? resend : { driver: 'log' } })],
})
```
:::
::

Read `email.canSend` in server code to check if Email is configured to send. It is `false` with the `log` driver, without `email`, and while a required driver option, such as the API key, is not set on the host. This check does not contact the provider. Use it to skip email verification, or to show a link on the page:

```ts [server/api/invite.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { email } from 'vite-hub/email'

export default defineEventHandler(async () => {
  const link = 'https://example.com/invite/123'
  if (!email.canSend) return { link }
  const [error] = await email.send({ from: 'team@example.com', to: 'ada@example.com', subject: 'Join the team', text: link })
  if (error) throw error
  return { sent: true }
})
```

ViteHub reads `env()` options when the app reads `email.canSend` or sends, not when it builds. So you do not need a build switch for a missing key: with `driver: 'resend'`, one build sends email when the host sets `RESEND_API_KEY`, and shows the link when it does not. On Cloudflare, `email.canSend` is also `false` without the `EMAIL` binding. A send without the key throws [`EMAIL_NOT_CONFIGURED`](/docs/email/diagnostics/email_not_configured), and its message names the variable to set.

In `vite dev` with the capture-only [development outbox](/docs/email/hosts#development-outbox) (no `development` or `remote: true`), `email.canSend` is `true` for a provider driver even without its key. With `development` or `remote: true`, the outbox sends through the provider, so it still needs the provider options. In ViteHub test mode, the test mailbox captures messages instead, so `email.canSend` is `true` for a provider driver without a key.

ViteHub writes the driver name, plain options, and `env()` declarations into a generated server-only module. A credential from an `env()` source without a default stays in the runtime environment.

## Send with PostHog

The `posthog` driver sends messages through the [PostHog transactional email API](https://posthog.com/docs/workflows/transactional-email-api). Before you configure it, set up a sender domain in PostHog and create a project secret API key that starts with `phs_`, with the **Transactional email** scope set to **Write**.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    email: {
      driver: 'posthog',
      options: {
        apiKey: env({ secret: true, source: env.source('POSTHOG_SECRET_API_KEY') }),
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({
    email: {
      driver: 'posthog',
      options: {
        apiKey: env({ secret: true, source: env.source('POSTHOG_SECRET_API_KEY') }),
      },
    },
  })],
})
```
:::
::

| Option | Default | Behavior |
| --- | --- | --- |
| `apiKey` | Required | A project secret API key that starts with `phs_`, with the **Transactional email** scope set to **Write**. A `phc_` project token does not work. |
| `endpoint` | `https://us.posthog.com` | Your PostHog host URL. Set `https://eu.posthog.com` for an EU project, or set the URL of your self-hosted instance. |
| `templateKey` | `email` | The template key for messages without a ViteHub template. Uses 1 to 256 letters, digits, `-`, or `_`. |

PostHog requires a template key on every send. For `email.send({ template })`, the driver sends the template name and replaces every character outside letters, digits, `-`, and `_` with `-` (for example, `billing/receipt` becomes `billing-receipt`). A message without a template uses `templateKey`.

A successful send returns `driver: 'posthog'` and the PostHog message ID as `id`. PostHog queues the message, so the returned ID does not prove delivery. The driver uploads each attachment to PostHog before it sends the message. If an upload fails, the driver sends nothing.

- Send each message to one `to` recipient. More recipients, and any `cc` or `bcc`, return `EMAIL_OPERATION_UNSUPPORTED`.
- `tags` works. Passing `metadata` returns `EMAIL_OPERATION_UNSUPPORTED`.
- `delay` works up to 7 days on PostHog Cloud.
- `idempotencyKey` accepts 1 to 255 visible ASCII characters without spaces. PostHog keeps a key for 7 days.
- Do not pass `delay` and `idempotencyKey` on the same message. The driver rejects that combination with `EMAIL_INVALID_MESSAGE`, because each call sets a new send time.
- The driver sends no distinct ID, so PostHog links email events to the person by email address.
- `email.sendBatch()` sends messages one by one.
- A rejected API key returns `EMAIL_AUTHENTICATION`. A rate limit returns `EMAIL_RATE_LIMITED` with `retryable: true`. A project spend limit or attachment upload quota returns `EMAIL_RATE_LIMITED` with `retryable: false`.

## Send over SMTP

The `smtp` driver sends each message to an SMTP server with [Nodemailer](https://nodemailer.com). Install `nodemailer` in your app. ViteHub does not install it for you, and it imports it only when it sends:

```bash [Terminal]
pnpm add nodemailer
```

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    email: {
      driver: 'smtp',
      options: {
        host: env({ source: env.source('SMTP_HOST') }),
        port: env({ source: env.source('SMTP_PORT') }),
        user: env({ source: env.source('SMTP_USER') }),
        pass: env({ secret: true, source: env.source('SMTP_PASS') }),
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({
    email: {
      driver: 'smtp',
      options: {
        host: env({ source: env.source('SMTP_HOST') }),
        port: env({ source: env.source('SMTP_PORT') }),
        user: env({ source: env.source('SMTP_USER') }),
        pass: env({ secret: true, source: env.source('SMTP_PASS') }),
      },
    },
  })],
})
```
:::
::

| Option | Default | Behavior |
| --- | --- | --- |
| `host` | Required | The SMTP server, such as `smtp.example.com`. |
| `port` | `465` when `secure` is true, else `587` | A number, or a string from `env()`. |
| `secure` | `true` on port 465, else `false` | `true` opens a TLS connection. `false` uses STARTTLS when available and requires it when you set login credentials. Also accepts the strings `'true'` and `'false'`. |
| `user`, `pass` | No login | Set both or neither. If the connection cannot be encrypted, the driver does not log in or send the message. |

The driver opens a new connection for each send. A successful result has `driver: 'smtp'` and the `Message-ID` as `id`. SMTP has no tags, metadata, scheduled delivery, or idempotency keys, so a message with one of them fails with `EMAIL_PROVIDER_FAILED`. A rejected login is `EMAIL_AUTHENTICATION`, and a server that answers `421`, `450`, `451`, or `452` is `EMAIL_RATE_LIMITED`.

If the server accepts only some recipients, `email.send()` returns `EMAIL_PROVIDER_FAILED`. The provider error at `error.cause` sets `retryable` to `false` and carries `{ accepted, rejected, messageId }` in its own `cause`. Do not retry the original message: the accepted recipients can already have received it. Check the relay logs before resending to any rejected recipients.

The `smtp` driver runs on Node hosts. Cloudflare Workers cannot open SMTP connections, so a Cloudflare build fails with [`EMAIL_HOST_UNSUPPORTED`](/docs/email/limits-and-errors#email_host_unsupported). A build without `nodemailer` fails with [`EMAIL_SMTP_NODEMAILER_MISSING`](/docs/email/diagnostics/email_smtp_nodemailer_missing).

## Configure another provider

For a provider other than `resend`, `posthog`, `smtp`, or `cloudflare`, write a driver module and set `driver` to its path. The path is relative to the project root. The module default-exports a function that gets `email.options`, with each `env()` value read, and returns an `EmailDriver`. `email.send()`, Forms, and the Agent `email()` Capability then send through it.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    email: {
      driver: './server/email-driver.ts',
      options: {
        apiKey: env({ secret: true, source: env.source('POSTMARK_TOKEN') }),
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({
    email: {
      driver: './server/email-driver.ts',
      options: {
        apiKey: env({ secret: true, source: env.source('POSTMARK_TOKEN') }),
      },
    },
  })],
})
```
:::
::

This example sends the message body and addresses, including `replyTo` from Forms. It does not forward headers, attachments, tags, metadata, scheduling, unsubscribe settings, or idempotency keys.

```ts [server/email-driver.ts]
import type { EmailAddress, EmailAddressList, EmailDriver } from 'vite-hub/email'

function formatAddress(address: EmailAddress): string {
  if (typeof address === 'string') return address
  if (!address.name) return address.email
  const name = address.name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return `"${name}" <${address.email}>`
}

function formatAddresses(value: EmailAddressList | undefined): string | undefined {
  if (value === undefined) return undefined
  const addresses = typeof value === 'string' || 'email' in value ? [value] : value
  return addresses.map(formatAddress).join(', ')
}

export default function postmarkDriver(options: { apiKey: string }): EmailDriver {
  return {
    name: 'postmark',
    async send(message) {
      const response = await fetch('https://api.postmarkapp.com/email', {
        method: 'POST',
        headers: { 'accept': 'application/json', 'content-type': 'application/json', 'x-postmark-server-token': options.apiKey },
        body: JSON.stringify({
          From: formatAddress(message.from),
          To: formatAddresses(message.to),
          Cc: formatAddresses(message.cc),
          Bcc: formatAddresses(message.bcc),
          ReplyTo: formatAddresses(message.replyTo),
          Subject: message.subject,
          HtmlBody: message.html,
          TextBody: message.text,
        }),
      })
      if (!response.ok) {
        const error = Object.assign(new Error(`Postmark answered ${response.status}`), { code: 'PROVIDER' as const, driver: 'postmark', status: response.status })
        return [error, undefined]
      }
      const { MessageID } = await response.json() as { MessageID: string }
      return [undefined, { at: new Date(), driver: 'postmark', id: MessageID }]
    },
  }
}
```

The host compiles the module with your app, so it can import any package. ViteHub calls the function for each send. In `vite dev`, the [development outbox](/docs/email/hosts#development-outbox) wraps it like a built-in driver. A path to a file that does not exist fails the build with [`EMAIL_DRIVER_MODULE_NOT_FOUND`](/docs/email/diagnostics/email_driver_module_not_found).

To send without the `email` helper, pass the driver to `createEmail()`.

Keep credentials in Server Env or your host's secret store, and pass them as `env()` declarations without defaults. A driver's `send()` returns `[error, data]`, the same order as `email.send()`: `[undefined, { id, driver, at }]` on success, or `[error, undefined]` with an error that has a `code` such as `PROVIDER` and the `driver` name.

- A driver object starts once per client. Sends at the same time share the pending start. After a failed start, the next send tries again.
- A driver factory creates and starts a driver for each send.
- The development outbox follows the same rules.
