---
title: Email
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Send email from your server through Resend, PostHog, SMTP, or Cloudflare, and write messages as Markdown or Vue templates.
navigation.order: 1
icon: i-lucide-mail
---

::product-hero{install="vitehub add email --option email.driver=resend" headline="Send transactional email with typed templates." tagline="Call `email.send()` from `vite-hub/email` with Markdown or Vue templates across Resend, PostHog, SMTP, and Cloudflare Email."}
  :landing-demo{name="email"}
::

The install command selects Resend. For Cloudflare Email, run `vitehub add email` on Cloudflare instead.

## Use it when

| You need | Use |
| --- | --- |
| Outbound transactional email with templates | Email |
| Background retries or delayed sends | [Queue](/docs/queue) |
| Two-way chat or incoming webhooks | [Channels](/docs/channels) |

## Hosts

::support-matrix{rows="email"}
::

[Compare Email hosts](/docs/email/hosts).

## What you get

- [Typed templates](/docs/email/server-api#send-a-template): render `.md` or `.vue` files in `server/emails` to HTML and text with checked `data`.
- [Host drivers](/docs/email/configure#start-with-email-true): Cloudflare defaults to Cloudflare Email. Other hosts configure `resend`, `posthog`, Node-only `smtp`, or a custom driver.
- [Outbox and test helper](/docs/email/hosts#development-outbox): `vite dev` captures sends in memory unless `remote: true`. Test without delivery using `createTestEmail()`.
- [Errors as values](/docs/email/limits-and-errors#handle-delivery-errors): delivery failures return `[error, sent]` with `EMAIL_*` codes. Configuration errors throw.
- [Agent Capability](/docs/email/agent-capability): let Agents send email under the same driver and sender policy.

## Limits

- Email never retries failed sends. Put retry and idempotency rules in Queue or Workflow.
- The development outbox stays in memory, clears on restart, and caps `outbox.limit` from 1 to 1,000.
- `smtp` does not run on Cloudflare Workers, and non-Cloudflare production builds require an explicit `email.driver`.

See [Limits and errors](/docs/email/limits-and-errors).

## Next

- [Send your first email](/docs/email/get-started)
- [Configure Email drivers](/docs/email/configure)
- [Read the server API](/docs/email/server-api)

::agent-only
Use Email for outbound transactional messages. Run `vitehub add email --option email.driver=resend` for Resend or `vitehub add email` for Cloudflare Email on Cloudflare. Email keeps delivery behind a provider-neutral driver and supports Markdown and Vue templates with a text fallback.

Keep recipients, sender identity, and delivery authorization in application policy. Use `createTestEmail()` from `vite-hub/email/test` or the local development outbox before sending to real recipients.

Prove rendered HTML and text output, a rejected address, and the provider response. Do not claim delivery from a queued request alone.
::
