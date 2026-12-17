---
title: Read the Forms inbox
description: Browse stored form submissions in the Console and change their status from the CLI, Agents, MCP, or server code.
navigation.title: Inbox
navigation.order: 9
navigation.kind: Guide
icon: i-lucide-mail-open
---

Browse and filter messages stored in `vitehub_form_submissions` in the Console. Use the CLI, MCP, or server code to change their status.

## What a message holds

Every stored submission has these fields:

| Field | Description |
| --- | --- |
| `id` | Submission UUID, taken from `Idempotency-Key` when sent. |
| `form` | Form name from `server/forms/<name>.ts`. |
| `data` | Validated JSON output from the form schema. |
| `page` | App path where the form was sent, or `null`. |
| `anchor` | Selected page text `{ selector, exact, prefix, suffix }`, or `null`. |
| `user` | Signed-in sender `{ id, name?, email? }`, or `null`. |
| `status` | Triage state: `open`, `done`, or `spam`. |
| `createdAt` | Unix timestamp in milliseconds when the message was stored. |
| `updatedAt` | Unix timestamp in milliseconds of the last status change. |

Each message starts in `open`. Mark it `done` once handled, or `spam` for unwanted submissions.

## Read from the CLI

List, inspect, and mark messages from the terminal:

```bash [commands/cli]
vitehub forms list --form contact --status open
vitehub forms get 72838d15-a93e-481a-9ede-af489f6fff06
vitehub forms mark 72838d15-a93e-481a-9ede-af489f6fff06 done
```

`vitehub forms list` prints a table of recent messages:

```txt [output/list.txt]
ID                                    FORM     STATUS  SENT AT                   TEXT
72838d15-a93e-481a-9ede-af489f6fff06  contact  open    2026-11-09T09:21:43.285Z  I want to build a shop.
```

| Flag | Commands | Purpose |
| --- | --- | --- |
| `--form <name>` | `list` | Filter by form name, such as `contact`. |
| `--status <status>` | `list` | Filter by `open`, `done`, or `spam`. |
| `--limit <n>` | `list` | Number of messages to return (`1` to `500`). |
| `--json` | `list`, `get`, `mark` | Print the [result document](/docs/cli/inspect#result-document). |

## Browse in the Console

Open the **Forms** section in the Console to browse stored messages. The view lists each message's form, status, text excerpt, sender, page link, and timestamp, with filters for Open, Done, Spam, and All.

The view is read-only. Use the [CLI](#read-from-the-cli) or the `forms.mark` operation to change a message's status.

## Read from an Agent or MCP

Forms registers three [Operations](/docs/console/operations) under the `forms` section:

| Operation | Kind | Purpose |
| --- | --- | --- |
| `forms.list` | `read` | List submissions, newest first, with optional `form`, `status`, `limit`, and `before`. |
| `forms.get` | `read` | Read one submission by `id`. |
| `forms.mark` | `write` | Mark one submission `open`, `done`, or `spam`. |

The Console view calls only `forms.list`. The CLI, Agents with the operations capability, and the Console MCP server can also call `forms.get` and `forms.mark`. For calls authorized through Console access, the `forms:read` grant allows `forms.list` and `forms.get`; `forms.mark` requires the full `forms` grant.

## Read from server code

Call [`installedForms()`](/docs/forms/server-api#inbox) from `vite-hub/forms/runtime` to read or update messages from your own server code. It returns `undefined` when the app has no forms installed:

```ts [server/utils/open-messages.ts]
import { installedForms } from 'vite-hub/forms/runtime'

export async function openMessages() {
  const forms = installedForms()
  if (!forms) return []
  const [error, messages] = await forms.inbox.list({ form: 'contact', status: 'open' })
  if (error) throw error
  return messages
}
```

> [!WARNING]
> `inbox` methods run no access checks. Never expose `installedForms()` directly on a public route without checking the caller first.

### Page through messages

`inbox.list()` returns messages newest first. Pass `limit` (default `100`, at most `500`; see [Limits](/docs/forms/limits-and-errors#limits)) and pass `before: { createdAt, id }` from the last item of the previous page to load the next page:

```ts [server/utils/all-messages.ts]
import type { FormSubmission } from 'vite-hub/forms'
import { installedForms } from 'vite-hub/forms/runtime'

export async function listAllContactMessages() {
  const forms = installedForms()
  if (!forms) return []
  const all: FormSubmission[] = []
  let before: { createdAt: number, id: string } | undefined

  while (true) {
    const [error, page] = await forms.inbox.list({ form: 'contact', limit: 100, before })
    if (error) throw error
    all.push(...page)
    const last = page.at(-1)
    if (!last || page.length < 100) return all
    before = { createdAt: last.createdAt, id: last.id }
  }
}
```

## Find the text a sender pointed at

When a client sends `_page` and `_anchor`, the submission stores `page` (the app path) and `anchor` (`{ selector, exact, prefix, suffix }`). The shape matches a [Comments](/docs/comments) text anchor, so `resolveAnchor()` from `@vite-hub/comments/client` locates the exact text on the page again:

```ts [app/lib/highlight-anchor.ts]
import { resolveAnchor } from 'vite-hub/comments/client'
import type { FormAnchor } from 'vite-hub/forms/client'

export function locateFeedback(anchor: FormAnchor) {
  return resolveAnchor({ kind: 'text', ...anchor })
}
```

To attach `_page` and `_anchor` from a client, see [Send the page and the selected text](/docs/forms/client#send-the-page-and-the-selected-text).
