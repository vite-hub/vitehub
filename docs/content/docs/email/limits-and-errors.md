---
title: Email limits and errors
description: Handle Email delivery errors by code, fix runtime, configuration, and build errors, and troubleshoot common failures.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Handle delivery errors

`email.send()` returns `[error, sent]`. On failure, `error` includes `code`, `why` (naming the driver), `fix`, `docs` ([Email diagnostics](/docs/email/diagnostics)), and `cause` (the provider error).

```ts [server/send.ts]
import { type EmailMessage, email } from 'vite-hub/email'

export async function send(message: EmailMessage) {
  const [error, sent] = await email.send(message)
  if (error) {
    console.error('Email delivery failed', { code: error.code, why: error.why })
    throw error
  }
  return sent
}
```

`error.code` has the type `EmailErrorCode`, the codes in the first table.

> [!WARNING]
> Log `cause` only on the server. Provider errors can contain addresses, credentials, response text, or infrastructure details.

`JSON.stringify(error)` includes `name`, `code`, `why`, `fix`, `docs`, and `retryable`, so you can return the error from a route or an Agent tool.

| Code | Driver code | Retry guidance |
| --- | --- | --- |
| `EMAIL_INVALID_MESSAGE` | `INVALID_OPTIONS` | Correct the message. Do not retry it unchanged. |
| `EMAIL_AUTHENTICATION` | `AUTH` | Fix the credentials before you retry. |
| `EMAIL_RATE_LIMITED` | `RATE_LIMIT` | Check `retryable`. A quota needs a reset or a higher limit. |
| `EMAIL_TIMEOUT` | `TIMEOUT` | Check the delivery logs if `retryable` is false. |
| `EMAIL_NETWORK` | `NETWORK` | Check the delivery logs if `retryable` is false. |
| `EMAIL_PROVIDER_FAILED` | `PROVIDER`, `UNSUPPORTED`, `CANCELLED`, an invalid message id, or any other failure | Read `cause` and the provider logs. |

Configuration errors throw instead, because the config must change before a send can work:

| Code | When |
| --- | --- |
| `EMAIL_NOT_CONFIGURED` | No provider is configured, a required driver option such as the API key has no value, or the driver reports `NOT_CONFIGURED`. |
| `EMAIL_INVALID_DRIVER` | `createEmail()` receives a value that is not a driver. |

Email does not retry automatically. A timeout or dropped response can happen after the provider accepted the message, so blind retries send duplicates. For an uncertain send with `retryable: true`, retry with the same message and `idempotencyKey` within the provider window (24 hours on Resend, 7 days on PostHog). After that window, check the provider delivery logs before sending again. Handle retries and idempotency in Queue, Workflow, or a driver built to decide.

## Runtime errors

### EMAIL_INVALID_MESSAGE

ViteHub or the driver rejected the message, for example for an empty address, a missing `from`, a non-HTTPS unsubscribe URL, or a message without `text` and `html`. `cause` names the field.

Resend and PostHog also report this code when the provider answers HTTP 400 or 422, for example for a sender on a domain that is not verified. `cause.message` holds the reason that the provider gave.

ViteHub also rejects fields no driver sends (`react`, `mjml`, `preheader`, `personalizations`); render the body first and pass `html` or `text`. `createEmail()` clients reject `template` because only `email.send()` renders templates.

A template send can also return [`EMAIL_TEMPLATE_RENDER_FAILED`](/docs/email/diagnostics/email_template_render_failed), and an unknown template name throws [`EMAIL_TEMPLATE_NOT_FOUND`](/docs/email/diagnostics/email_template_not_found).

### EMAIL_AUTHENTICATION

The provider rejected the credentials or the sender. Check the API key or binding, and the sender domain. For Resend, check that the key exists, is active, and allows sending from the verified domain. For PostHog, check that the project secret API key (`phs_`) is active, its **Transactional email** scope is **Write**, and `endpoint` matches your PostHog host.

### EMAIL_RATE_LIMITED

If `retryable` is true, retry later with backoff. When Resend reports a daily or monthly quota, or PostHog reports a project spend limit or daily attachment upload quota, `retryable` is false. Wait for the quota to reset or raise the sending limit.

### EMAIL_TIMEOUT

Delivery did not finish before the transport timeout. The provider may have accepted the message. Check its delivery logs before sending again, or follow the retry guidance above for a Resend or PostHog send with `retryable: true`.

### EMAIL_NETWORK

The connection failed or the provider returned a server error. Check the delivery logs for an accepted message. On a connection failure, check DNS and outbound network access from the server.

### EMAIL_PROVIDER_FAILED

Delivery failed for a reason no other code covers. Read `cause` in server logs and the provider's delivery logs.

## Configuration errors

### EMAIL_NOT_CONFIGURED

Set `vitehub({ email: { driver, options } })`. When a driver reports invalid options, `cause` names the option. Restart the dev server, then call `email.send()` again.

### EMAIL_INVALID_DRIVER

Pass a driver from `@vite-hub/email/drivers/*`, or an object with a `name` and a `send()` function.

## Build errors

The Vite plugin throws these while it reads the config or templates.

### EMAIL_UNKNOWN_DRIVER

Set `driver` to `"resend"`, `"posthog"`, `"smtp"`, `"cloudflare"`, `"log"`, or the path of a [driver module](/docs/email/configure#configure-another-provider) that starts with `./` or `../`.

### EMAIL_HOST_UNSUPPORTED

The `cloudflare` driver needs a Cloudflare host. Deploy to Cloudflare, or use `resend` or `posthog`.

The `smtp` driver cannot run on Cloudflare, because Workers cannot open SMTP connections. On Cloudflare, use `cloudflare`, `resend`, `posthog`, or a [driver module](/docs/email/configure#configure-another-provider) that sends over HTTP.

### EMAIL_SECRET_DEFAULT

A secret Email option has a default. Defaults go into build output, so remove the default and set the secret in the host environment.

### EMAIL_SYNC_OPTION_REQUIRED

An Email option uses `env.provider()`. Email reads its options synchronously, so use `env.source()`.

### EMAIL_INVALID_OUTBOX

Set `email.outbox` to `false`, or to `{ limit }` with an integer `limit` from 1 to 1000. A dev send stays in the outbox unless you set `email.development` or `email.remote: true`.

### EMAIL_INVALID_REMOTE

`email.remote` must be a boolean. Set `remote: true` to send `vite dev` email through the provider, or remove it to keep dev sends in the outbox.

### EMAIL_REMOTE_REQUIRED

`vite dev` has `email.outbox: false` without `email.remote: true`, so a dev send has nowhere to go. Remove `outbox: false`, or set `remote: true` to send dev email through the provider. Builds do not check this.

### EMAIL_INVALID_TEMPLATE

Import `#vitehub/emails/<name>`, where `<name>` is the path under `server/emails` without `.md` or `.vue`. Files and folders whose names start with `_` are partials, not templates.

### EMAIL_DUPLICATE_TEMPLATE

Two template files under the `server/emails` roots have the same name, such as `welcome.md` and `welcome.vue`. Rename or remove one.

### EMAIL_CLI_USAGE

`vitehub email` got an option or value it cannot use. Run `vitehub email --help`.

## Troubleshoot common failures

### The development outbox is empty

The outbox exists only in `vite dev` and keeps messages in memory, so a restart clears it. Send a message after the dev server starts, then run `vitehub email outbox list`. `EMAIL_OUTBOX_DISABLED` means the app sets `outbox: false`.

`EMAIL_OUTBOX_IN_BUILD` means the command reads a build, for example with `--url`. Build output has no outbox. With `driver: 'log'`, check the server log. If you use a provider, check its delivery logs.
