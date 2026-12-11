---
title: Forms
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Define a form with a schema. ViteHub validates submissions, blocks spam, stores messages in an inbox, and sends email alerts.
navigation.order: 1
icon: i-lucide-inbox
---

::product-hero{install="pnpm add @vite-hub/forms valibot" headline="Validate visitor forms, block spam, store messages." tagline="Define forms with `defineForm()` from `vite-hub/forms` and a Standard Schema. Store messages in Database and send email alerts."}
  :landing-demo{name="forms"}
::

## Use it when

| You need | Use |
| --- | --- |
| Private visitor forms with validation and spam checks | Forms |
| Public or team threads pinned to live pages | [Comments](/docs/comments) |
| Transactional mail without form storage | [Email](/docs/email) |

## Hosts

::support-matrix{rows="database,email"}
::

Inbox storage uses your Database; alerts use Email. To run without a Database, set `store: false` and provide `notify.email` or `onSubmit`.

## What you get

- [Spam guard by default](/docs/forms/protect#the-checks-in-order): checks method, content type, origin, body size, honeypot, and per-address rate limits.
- [Standard Schema validation](/docs/forms/configure#write-the-schema): validates submissions with Valibot, Zod, or ArkType and returns field errors.
- [Inbox and email alerts](/docs/forms/inbox): stores messages in `vitehub_form_submissions`, lists them in Console and CLI, and sends email.
- [One schema, every surface](/docs/forms/mcp-and-chat): renders Vue `AutoForm` views, MCP elicitations, and Slack or Teams modals from one schema.
- [Custom submit hooks](/docs/forms/configure#run-code-on-each-submit): runs `onSubmit` after validation. A retry of a stored submission with the same values and `Idempotency-Key` does not run the hook or send email again. With `store: false`, retries are not deduplicated.

## Limits

- Default `maxBytes` is 64 KB with a 1,024-byte floor. Default `rateLimit` is 5 messages per minute per address.
- Fixed caps: 2,000 characters for `_page`, 500 for `_anchor.selector`, 1,000 for `_anchor.exact`, and 64 each for `_anchor.prefix` and `_anchor.suffix`.
- `forms.list()` returns 100 messages by default, 500 at most. `Idempotency-Key` requires a UUID; non-UUIDs return 400.

See [Limits and errors](/docs/forms/limits-and-errors).

## Next

- [Add a contact form](/docs/forms/get-started)
- [Read the server API](/docs/forms/server-api)

::agent-only
Use Forms for validated visitor or user submissions with spam protection, Database inbox storage, email alerts, and `onSubmit` hooks.

Put one `defineForm()` default export from `vite-hub/forms` per file in `server/forms/<name>.ts`; ViteHub mounts `POST /_vitehub/forms/<name>`. Share the Standard Schema (Valibot, Zod, or ArkType) with `AutoForm` from `vite-hub/forms/vue` or `submitForm()` from `vite-hub/forms/client`. To store submissions, use a Database and apply the `vitehub_form_submissions` migration before production deployment (`FORMS_TABLES_MISSING`). To run without a Database, set `store: false` and provide `notify.email` or `onSubmit`.

Definition and schema drawing checks throw diagnostics. Runtime and client methods (`submitForm()`, `checkForm()`, `forms.list()`, `forms.get()`, `forms.setStatus()`) return `[error, data]`. Honeypot submissions answer `202 { ok: true }` without storing anything.

Prove a form by posting valid JSON (201), invalid input (400 with field issues), a filled honeypot (202 not stored), and reading the inbox with `vitehub forms list --status open`.
::
