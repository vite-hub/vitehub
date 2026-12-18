---
title: Email hosts
description: See what each Email driver can do, how options behave on each host, the development outbox, and runtime requirements.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## What each driver can do

Read `email.capabilities` in server code to see what the driver accepts. A send with an option that the driver lacks returns `EMAIL_OPERATION_UNSUPPORTED` with the reason, and sends nothing. `to`, `replyTo`, `headers`, `attachments`, and `unsubscribe` work on every driver. `cc` and `bcc` work on every driver with `multipleRecipients`.

| Capability | Resend | PostHog | SMTP | Cloudflare | Log |
| --- | --- | --- | --- | --- | --- |
| `delay` | Yes. Resend sends the message later, up to 30 days. | Yes. PostHog Cloud sends the message later, up to 7 days. | No. SMTP sends at once. | No. The binding sends at once. | Yes. The log prints it and sends nothing. |
| `idempotencyKey` | Yes. Resend keeps a key for 24 hours. | Yes. PostHog keeps a key for 7 days. | No. Add a Database to make it work. | No. Add a Database to make it work. | Yes. The log prints it and sends nothing. |
| `metadata` | Yes. | No. PostHog has no metadata field. Use `tags`. | No. SMTP has no field for it. | No. The binding has no field for it. | Yes. |
| `multipleRecipients` | Yes. | No. One `to` recipient only, with no `cc` or `bcc`. | Yes. | Yes. The structured builder sends all recipients in one call. | Yes. |
| `tags` | Yes. | Yes. PostHog attaches them to email events. | No. SMTP has no field for it. | No. The binding has no field for it. | Yes. |

With a [Database](/docs/database), `idempotencyKey` works on every driver. ViteHub runs the send through `withIdempotency()` and keeps the key for one day, so a repeat returns the first result and sends nothing. A failed send frees the key. Without a Database, `email.capabilities.idempotencyKey` is `false` for SMTP and Cloudflare.

The Cloudflare driver sends with the structured builder of the `EMAIL` binding. It sends `to`, `cc`, and `bcc` in one call, and returns the message ID of Cloudflare. The binding takes one `replyTo` address, sets the `Message-ID` header itself, and accepts only `mailto:` addresses in `List-Unsubscribe`. ViteHub returns `EMAIL_INVALID_MESSAGE` for these instead of sending. A driver that you build with your own `EmailMessage` option sends raw MIME to one recipient, and `multipleRecipients` is `false` for it.

`email.sendBatch()` sends up to 100 messages in one request on Resend. On Resend, a message with an attachment, a `delay`, or an `idempotencyKey` sends on its own. PostHog, SMTP, Cloudflare, and Log send batch messages one by one. Resend and PostHog reject a message that has both `delay` and `idempotencyKey`, because each call sets a new send time.

## Provider behavior for Resend

Use the quick-start config, `vitehub({ email: { driver: 'resend', options } })`. A successful result has `driver: 'resend'`. ViteHub maps provider errors to `EMAIL_*` codes and keeps the original error in `cause`.

## Development outbox

In `vite dev`, `vitehub({ email })` wraps the provider driver with a development outbox. Each `email.send()` records one message in server memory. `vite build` generates only the provider driver, never the outbox.

The outbox records:

- the sender, recipients, `cc`, `bcc`, and `replyTo`
- the subject, text body, and HTML body
- the headers after ViteHub adds unsubscribe headers
- attachment names, content types, and sizes, but not attachment content
- tags, metadata, the provider driver name, and the delivery result

Messages show as Sending while the provider is pending, in the order they were sent.

By default, a dev send stays in the outbox. The provider gets no request, `email.send()` returns an `outbox-<n>` id with `driver: 'outbox'`, and ViteHub does not read the provider options. So a signup flow you test in `vite dev` sends no real email.

To test delivery with a local SMTP server, install `nodemailer` with `pnpm add -D nodemailer` and set `development`. This example runs the dev server on Node and deploys to Cloudflare.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    email: {
      driver: 'cloudflare',
      development: {
        driver: 'smtp',
        options: { host: '127.0.0.1', port: 1025 },
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  nitro: { devServer: { runner: 'node-worker' } },
  plugins: [vitehub({
    host: 'cloudflare',
    email: {
      driver: 'cloudflare',
      development: {
        driver: 'smtp',
        options: { host: '127.0.0.1', port: 1025 },
      },
    },
  })],
})
```
:::
::

The development provider gets only its own options. The outbox records the result, including errors. If SMTP fails, the send fails without contacting Cloudflare. The build skips the development driver, its dependencies and its Env declarations. Combining `development` with `remote: true` or `outbox: false` fails with `EMAIL_DEVELOPMENT_CONFLICT`.

Set `remote: true` to send real email from `vite dev` through the deployed provider. The outbox records each message, then sends it through the provider. The first send prints `` [vitehub] Email is remote: `vite dev` sends real email through resend. `` Builds ignore `remote`, so build output stays the same.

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
      remote: true,
      outbox: { limit: 100 },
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
      remote: true,
      outbox: { limit: 100 },
    },
  })],
})
```
:::
::

| Option | Type | Default | Behavior |
| --- | --- | --- | --- |
| `remote` | `boolean` | `false` | `true` sends each dev message through the provider after the outbox records it. `false` keeps dev sends in the outbox. |
| `outbox.limit` | `number` | `50` | Messages to keep, from 1 to 1000. The oldest goes first. |

Set `outbox: false` to turn the outbox off. A dev send then goes straight to the provider, so `outbox: false` needs `remote: true`. Without it, `vite dev` fails with [`EMAIL_REMOTE_REQUIRED`](/docs/email/limits-and-errors#email_remote_required).

- Each dev server has its own outbox. A restart starts an empty one.
- The outbox hides header and metadata values with secret names, and credentials in delivery errors.
- It keeps message bodies as your app rendered them.

Inspect the outbox with the [CLI](/docs/cli/primitives#inspect-the-email-development-outbox) or in the [Console](/docs/console) **Email** section:

```bash [Terminal]
pnpm vitehub email outbox list
pnpm vitehub email outbox get outbox-1 --html > message.html
pnpm vitehub email preview welcome --data '{"user":{"name":"Ada"}}'
```

`vitehub email outbox` runs the `email.outbox-*` [operations](/docs/console/operations) in the app, so it needs this project's dev server running. With `--url`, it reads the outbox of a deployed app with the Console on, but only `vite dev` captures messages. `vitehub email preview` needs no server. The Console never renders captured HTML. It shows the HTML source as text.

## Requirements

- `vite-hub/email` and the standalone `@vite-hub/email` package need Node.js 24.15 or later.
- Provider config needs Vite 8 or later. `createEmail()` clients do not need Vite.
- Runtime support comes from the built-in or custom driver you pick. The `smtp` driver needs a Node host and the `nodemailer` package.

Email owns the driver contract, the built-in Resend, PostHog, SMTP, and Cloudflare Email transports, delivery, errors, Markdown templates, and test capture. To run work later or in steps, use Queue, Workflow, and Schedule.

## Related guides

Read [Send email with Resend](/docs/email/resend) for deploy credentials and
delivery checks.
