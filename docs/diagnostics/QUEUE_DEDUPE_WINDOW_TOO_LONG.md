---
description: "Fix QUEUE_DEDUPE_WINDOW_TOO_LONG in ViteHub. A Vercel Queue send asks for a dedupeFor longer than Vercel holds a key."
seo.title: "QUEUE_DEDUPE_WINDOW_TOO_LONG"
---

`useQueue(name).send(payload, { idempotencyKey, dedupeFor })` on Vercel returns `QUEUE_DEDUPE_WINDOW_TOO_LONG` in `[error, data]`. ViteHub sent nothing.

## Why it happens

Vercel holds an `idempotencyKey` itself, for the `retention` of the job and at most 24 hours. ViteHub cannot hold a key for longer on Vercel, so a longer `dedupeFor` would be a promise it cannot keep.

## Fix it

Send with a `dedupeFor` of 24 hours or less, and a `retention` that is at least as long as it. For a longer window, use the `postgres` driver, or Cloudflare with a Default Database: both keep the key in your database.

## Related

- [Hold a key for a window](/docs/queue/server-api#hold-a-key-for-a-window)
- [Queue enqueue options](/docs/queue/server-api#queue-enqueue-options)
