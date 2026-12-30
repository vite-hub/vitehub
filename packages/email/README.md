# `@vite-hub/email`

[![npm version](https://img.shields.io/npm/v/@vite-hub/email)](https://npmx.dev/package/@vite-hub/email)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/email)](https://npmx.dev/package/@vite-hub/email)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/email` connects declaratively configured provider drivers to ViteHub runtime delivery, normalized errors, Dynamic Markdown, and deterministic test capture.

Apps turn Email on with `vitehub({ email })` and use `vite-hub/email` and `vite-hub/email/markdown`. Import built-in provider drivers from `@vite-hub/email/drivers/*`; test utilities stay on this owner package. `@vite-hub/email/vite` exports `hubEmail()`, the plugin that `vitehub({ email })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

## Requirements

- Node.js 24.15 or later.
- Vite 8 or later for provider configuration and generated runtime wiring.
- The credentials required by your selected driver.

The SMTP driver requires TLS when you configure a login. If the relay accepts only some recipients, the driver returns an error; do not retry the entire send.

The Vite integration composes one provider driver from a built-in name or an app driver module, and runtime Env declarations.

## Quickstart

Install the package:

```bash
pnpm add vite-hub @vite-hub/email @vite-hub/env
```

Configure the provider with Vite:

```ts
// vite.config.ts
import { env } from "@vite-hub/env"
import { vitehub } from "vite-hub"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vitehub({
    email: {
      driver: "resend",
      options: {
        apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }),
      },
    },
  })],
})
```

Set `RESEND_API_KEY` in the server runtime environment. Keep provider credentials in a local or deployment secret store; only the Env declaration is evaluated during Vite config, while the credential resolves for every send. Literal options and non-secret Env defaults are included in build output, so never use literal options for credentials; ViteHub rejects defaults on declarations marked secret. Do not expose credentials through a `VITE_`-prefixed environment variable.

Server code can now use the configured Runtime Helper:

```ts
import { email } from "@vite-hub/email"

const [error, sent] = await email.send({
  from: "hello@example.com",
  to: "you@example.com",
  subject: "Welcome",
  text: "Welcome to ViteHub.",
})
if (error) throw error
```

A message needs `text`, `html`, or both, or a template in `server/emails` (see [Send a template](#send-a-template)). ViteHub does not render provider templates, React, MJML, Handlebars, or Liquid; render the body first and pass `html` or `text` (for example `email.send({ from, to, subject, html: renderWelcome(user) })`). `tags` and `delay` (a duration such as `"1h"`) work on Resend and PostHog (up to 7 days on PostHog Cloud); `metadata` works only on Resend. `idempotencyKey` works natively on Resend and PostHog, and on every driver when the app has a default or single Database. Both Resend and PostHog reject `idempotencyKey` combined with `delay`. The Cloudflare driver accepts one `replyTo`, no `Message-ID`, and only `mailto:` in `List-Unsubscribe`. `email.sendBatch(messages)` returns `{ created, errors }`. Check `email.capabilities` before calling; unsupported options return `EMAIL_OPERATION_UNSUPPORTED` without sending.

`send()` returns `[error, sent]`. On success, `sent` is `{ id, driver }`, and the provider supplies `id`. On failure, `error.code` is one of the `EmailErrorCode` values, `error.why` and `error.fix` explain it, and `error.cause` keeps the provider error. `error.retryable` is set with `withRetryable()` from `@vite-hub/runtime`: an own property, shown in `error.toJSON()` and in a copy of the error. It is `true` when the same send can work later without a duplicate, such as after a rate limit. A daily or monthly quota on Resend, or a project spend limit or daily upload quota on PostHog, sets `retryable` to `false`. Wait for the quota to reset or increase the limit. `send(message, { signal, timeout })` stops the wait when the signal aborts, or returns `EMAIL_TIMEOUT` when `timeout`, such as `"10s"`, passes. The provider can have accepted the message in both cases. A missing provider or invalid driver options throw `EMAIL_NOT_CONFIGURED`. See [Email limits and errors](https://vitehub.dev/docs/email/limits-and-errors).

## Grant an Agent permission to send

The official [`email()` Agent Capability](https://vitehub.dev/docs/email/agent-capability) exposes one policy-controlled plain-text send tool through the configured Email provider. The application fixes the sender and keeps provider credentials below the Capability boundary; richer messages remain application-owned compositions.

## Compose dynamic Markdown

`renderEmailMarkdown()` resolves `@vite-hub/markdown-template` data, conditions, and fragments before Comark renders the HTML body.

```ts
import { email } from "@vite-hub/email"
import { renderEmailMarkdown } from "@vite-hub/email/markdown"

const body = await renderEmailMarkdown("# Welcome {{ data.user.name }}\n\nYour workspace is ready.", {
  data: { user: { name: "Ada" } },
})

const [error] = await email.send({
  ...body,
  from: "hello@example.com",
  to: "you@example.com",
  subject: "Your workspace is ready",
})
if (error) throw error
```

`renderEmailMarkdown()` returns `{ subject?, html, text }`. `subject` is set when the Markdown starts with `subject:` frontmatter. `html` contains rendered HTML. `text` contains the fully composed Markdown, which remains readable in text clients and keeps composition deterministic. Supply your own `text` when you need a marker-free plain-text version.

### Send a template

Place reusable Markdown under `server/emails`, or a [Vue component](#vue-templates). `subject:` frontmatter sets the subject and can read `{{ data.* }}` values as plain text. A file or folder whose name starts with `_` is a partial, not a template:

```md [server/emails/welcome.md]
---
subject: Welcome, {{ data.user.name }}
---

# Welcome {{ data.user.name }}

Your workspace is ready.
```

Send it by name. `email.send()` renders the template once to its subject, HTML, and text. A `subject` in the message overrides the subject of the template, and a template without `subject:` frontmatter needs one (`EMAIL_TEMPLATE_SUBJECT_REQUIRED`):

```ts
import { email } from "@vite-hub/email"

const [error] = await email.send({
  template: "welcome",
  data: { user: { name: "Ada" } },
  from: "hello@example.com",
  to: "you@example.com",
})
if (error) throw error
```

TypeScript completes `template` with the names under `server/emails`, and types `data` from the `data.*` values that the template reads. An unknown name or wrong `data` does not compile. The Vite integration writes these types to `.vitehub/types/email-templates.d.ts`, only when the app has templates. When `data` does not fit at runtime, `send()` returns `EMAIL_TEMPLATE_RENDER_FAILED`.

To render a template without sending it, import its typed async renderer:

```ts fragment
import renderWelcome from "#vitehub/emails/welcome"

const { subject, html, text } = await renderWelcome({ user: { name: "Ada" } })
```

Nested paths keep their relative name. For example,
`server/emails/monthly/recap.md` becomes
`#vitehub/emails/monthly/recap`. The Vite integration writes exact module types
to `.vitehub/types/email.d.ts` and bundles templates for provider builds under
`.vitehub/email/templates`.

The renderer does not sanitize authored HTML or trusted Markdown fragments, and it does not inline email CSS. Use scalar `{{ data.value }}` bindings for untrusted text, and sanitize untrusted content before passing it through a `:insert{:markdown="data.fragment"}` component.

### Vue templates

A `.vue` file under `server/emails` is also a template. ViteHub compiles it with the app's `@vitejs/plugin-vue` and renders it with `vue/server-renderer`. Install `vue` in the app. Nuxt adds the plugin, and a Vite or Nitro app adds `vue()` to its Vite `plugins`. The props of the component are the `data` of the template, and `<EmailSubject>` sets the subject:

```vue fragment
<script setup lang="ts">
import { EmailSubject } from "@vite-hub/email/vue"
import Layout from "./_layout.vue"

defineProps<{ name: string, team: string }>()
</script>

<template>
  <Layout>
    <EmailSubject>Join {{ team }}</EmailSubject>
    <h1>Hi {{ name }}</h1>
  </Layout>
</template>
```

`_layout.vue` is a partial that templates import as a component. Import each component that a template uses: Nuxt auto-imports do not apply to Email templates. `text` comes from the rendered HTML, with the same Markdown markers as a Markdown template. The build stops with `EMAIL_VUE_MISSING` when the app cannot import `vue`, and with `EMAIL_VUE_PLUGIN_MISSING` when the Vite config has no `@vitejs/plugin-vue`.

TypeScript requires a `subject` on Vue template sends because `<EmailSubject>` may not render on every path. A subject in the message overrides the rendered subject.

## Test without delivery

`createTestEmail()` uses an isolated in-memory mailbox with the same message contract as a production client:

```ts
import { expect, it } from "vitest"
import { createTestEmail } from "@vite-hub/email/test"

it("sends a welcome email", async () => {
  const mail = createTestEmail()

  await expect(mail.send({
    from: "hello@example.com",
    to: "you@example.com",
    subject: "Welcome",
    text: "Hello",
  })).resolves.toEqual([undefined, { driver: "memory", id: "memory-1" }])

  expect(mail.messages[0]?.subject).toBe("Welcome")
})
```

Captured messages are cloned before storage. `clear()` empties the mailbox and restarts deterministic IDs at `memory-1`.

## Inspect development sends

In `vite dev`, Email wraps the provider driver with a development outbox. Each `email.send()` call records the headers, recipients, subject, text and HTML bodies, attachment metadata, provider name, and delivery result in the memory of the server runtime. Build output never contains the outbox.

By default a dev send stays in the outbox. The provider gets no request, and `email.send()` returns an `outbox-<n>` id with `driver: "outbox"`. Set `remote: true` to send real email from `vite dev`: the outbox records each message and then sends it through the provider. Pending sends appear as Sending. The first remote send prints `` [vitehub] Email is remote: `vite dev` sends real email through <provider>. `` Builds ignore `remote`. Each development runtime has separate messages, limits, and outbox IDs.

```ts
import { env } from "@vite-hub/env"
import { vitehub } from "vite-hub"

vitehub({
  email: {
    driver: "resend",
    options: { apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }) },
    // Send real email from `vite dev`. Keep the newest 100 messages.
    remote: true,
    outbox: { limit: 100 },
  },
})
```

To send through a local SMTP server and use Cloudflare in a build, install `nodemailer` as a dev dependency and set `email: { driver: "cloudflare", development: { driver: "smtp", options: { host: "127.0.0.1", port: 1025 } } }`. The development driver replaces the driver and all its options. The outbox records each result. A failure goes back to the caller. ViteHub never tries the deployed driver. Use this option with the outbox enabled and omit `remote: true`.

`limit` defaults to `50` and accepts 1 to 1000. `outbox: false` disables the outbox and needs `remote: true`; without it, `vite dev` fails with `EMAIL_REMOTE_REQUIRED`. `remote` that is not a boolean fails with `EMAIL_INVALID_REMOTE`. A restart clears it. Header and metadata values with secret names, and credentials in delivery errors, are redacted. Message bodies are kept as rendered.

Read the outbox from a running Development Server, or render a template without sending it. The commands run the `email.outbox-list`, `email.outbox-show`, `email.outbox-clear`, and `email.preview` operations, which the Console and agents can also run:

```bash
pnpm vitehub email outbox list
pnpm vitehub email outbox get outbox-1 --html
pnpm vitehub email outbox clear
pnpm vitehub email preview welcome --data '{"user":{"name":"Ada"}}'
```

`email outbox clear` asks for confirmation on a terminal and refuses elsewhere; scripts pass `--yes` (or `-y`).

Application code can select its generated outbox identity through `@vite-hub/email/runtime/console`:

```ts
import { clearEmailOutbox, emailOutboxRuntimeId, getEmailOutboxMessage, listEmailOutbox } from "@vite-hub/email/runtime/console"

const captured = listEmailOutbox(emailOutboxRuntimeId)
const message = getEmailOutboxMessage("outbox-1", emailOutboxRuntimeId)
clearEmailOutbox(emailOutboxRuntimeId)
```

Pass this identity to each reader to inspect this application's configured Email client. Calls without an identity use the standalone default store. Production and disabled outboxes expose `"disabled"` and contain no captured messages.

`emailConsoleSection` adds an **Email** section to the ViteHub Console. It passes the generated definition's `outboxRuntimeId` to `readEmailOutboxConsoleRecords(runtimeId)` from `@vite-hub/email/runtime/console` on each request and shows the HTML body as escaped source text. It never renders captured HTML.

## Use another provider

Set `driver` to `resend`, `posthog`, `smtp`, or `cloudflare` and declare its options in `vitehub({ email: { driver, options } })`. The `posthog` driver reads `apiKey` (a `phs_` project secret API key with Transactional email Write scope), `endpoint`, and `templateKey`, and sends to one `to` recipient per message, with up to 10 addresses each in `cc` and `bcc`. The `smtp` driver reads `host`, `port`, `secure`, `user`, and `pass`, sends with the optional `nodemailer` peer, and runs on Node hosts only. For another provider, set `driver` to the path of a driver module, such as `"./server/email-driver.ts"`. The path is relative to the project root. The module default-exports a function that gets `options`, with each `env()` value read, and returns an `EmailDriver`. The host compiles it with the app. Set `driver` to `log` for a build without a provider: `email.send()` prints each message with `console.info` and sends nothing, and `email.canSend` is `false`. `email.canSend` is also `false` without Email, and while a required driver option, such as the API key, is not set on the host, so the app can show a link on the page instead. ViteHub reads `env()` options at runtime, so one build sends when the host sets the key. Programmatic clients can implement the exported `EmailDriver` interface or import a built-in driver from `@vite-hub/email/drivers/*`. A driver's `send()` returns `[error, data]`, the same order as `email.send()`.

`createEmail()` initializes a driver object once per client, shares pending initialization across concurrent sends, and retries after initialization fails. A driver factory resolves and initializes a driver for each send so request-scoped provider options stay current. The development outbox preserves these lifecycle rules.

The capture-only development outbox (no `development` or `remote: true`) and the ViteHub test mailbox do not need provider options. For a provider driver, `email.canSend` is `true` in these modes even without a key.

Read the complete [Email guide and API reference](https://vitehub.dev/docs/email).
