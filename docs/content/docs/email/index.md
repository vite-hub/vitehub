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

## How it works

::how-it-works
### [Write the template](/docs/email/server-api#send-a-template)

TypeScript reports a value that the template needs and your call leaves out.

```md [server/emails/welcome.md] {2} fragment
---
subject: Welcome, {{ data.user.name }}
---
# Welcome {{ data.user.name }}
Your workspace is ready.
```

| Part | Ada gets |
| --- | --- |
| Subject | `Welcome, Ada` |
| Heading | `Welcome Ada` |

### [Send the email](/docs/email/hosts#development-outbox)

In development, the message stays in an outbox. The provider gets no request.

```ts [server/api/welcome.post.ts] {2} fragment
const [error, sent] = await email.send({
  template: 'welcome',
  data: { user: { name: 'Ada' } },
  from: 'verified-sender@example.com',
  to: 'ada@example.com',
})
if (error) throw error
return sent
```

| Send | Result |
| --- | --- |
| `vite dev` | `{ "id": "outbox-1", "driver": "outbox" }` |
| Production, with Resend | `{ "id": "<message-id>", "driver": "resend" }` |
| Resend, sender domain not verified | `EMAIL_AUTHENTICATION` |
::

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
