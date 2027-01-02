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

Set `RESEND_API_KEY` in the server runtime environment. Never use literal options for credentials, and do not expose credentials through a `VITE_`-prefixed environment variable.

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

### Send a template

Place reusable Markdown or Vue templates under `server/emails`:

```md [server/emails/welcome.md]
---
subject: Welcome, {{ data.user.name }}
---

# Welcome {{ data.user.name }}

Your workspace is ready.
```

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

## User reference

- [Email configuration](https://vitehub.dev/docs/email/configure) for `driver` (`resend`, `posthog`, `smtp`, `cloudflare`, `log`, or a `./` driver module), `options`, `email.canSend`, and driver lifecycle rules.
- [Email server API](https://vitehub.dev/docs/email/server-api) for `email.send()`, `email.sendBatch()`, `renderEmailMarkdown()`, Markdown and Vue templates (`#vitehub/emails/*`, `<EmailSubject>`), and `createTestEmail()` / `createMemoryEmailDriver()`.
- [Email hosts](https://vitehub.dev/docs/email/hosts) for `email.capabilities`, provider limits, and the [development outbox](https://vitehub.dev/docs/email/hosts#development-outbox) (`development`, `remote`, `outbox`, CLI outbox commands).
- [Email limits and errors](https://vitehub.dev/docs/email/limits-and-errors) for `EmailErrorCode`, retry guidance, and build errors.
- [Email Agent Capability](https://vitehub.dev/docs/email/agent-capability) for granting an Agent policy-controlled plain-text send permission.

## Contributor contracts

- **Error contract**: `error.retryable` is set with `withRetryable()` from `@vite-hub/runtime`: an own property shown in `error.toJSON()` and in a copy of the error. `send(message, { signal, timeout })` stops the wait when the signal aborts, or returns `EMAIL_TIMEOUT` when `timeout` (such as `"10s"`) passes; the provider can have accepted the message in both cases.
- **Plain text**: `renderEmailMarkdown()` returns the composed Markdown as `text`. Supply your own `text` when you need a version without Markdown markers.
- **CLI operations**: Outbox and preview commands run `email.outbox-list`, `email.outbox-show`, `email.outbox-clear`, and `email.preview`. `email outbox clear` asks for confirmation on a terminal and refuses elsewhere; scripts pass `--yes` (or `-y`).
- **Console outbox runtime**: Application code can select its generated outbox identity through `@vite-hub/email/runtime/console`:

```ts
import { clearEmailOutbox, emailOutboxRuntimeId, getEmailOutboxMessage, listEmailOutbox } from "@vite-hub/email/runtime/console"

const captured = listEmailOutbox(emailOutboxRuntimeId)
const message = getEmailOutboxMessage("outbox-1", emailOutboxRuntimeId)
clearEmailOutbox(emailOutboxRuntimeId)
```

Pass `emailOutboxRuntimeId` to each reader to inspect this application's configured Email client. Calls without an identity use the standalone default store. Each development runtime has separate messages, limits, and outbox IDs. Build output never contains the outbox; production and disabled outboxes expose `"disabled"` and contain no captured messages. `emailConsoleSection` adds an **Email** section to the ViteHub Console, passes the generated definition's `outboxRuntimeId` to `readEmailOutboxConsoleRecords(runtimeId)` on each request, and shows HTML as escaped source text without rendering captured HTML.

Read the complete [Email guide and API reference](https://vitehub.dev/docs/email).
