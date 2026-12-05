---
description: "Fix QUEUE_IDEMPOTENCY_NEEDS_DATABASE in ViteHub. A Cloudflare send has idempotencyKey, and the app has no Default Database."
seo.title: "QUEUE_IDEMPOTENCY_NEEDS_DATABASE"
---

`sendQueue(name, payload, { idempotencyKey })` on Cloudflare returns `QUEUE_IDEMPOTENCY_NEEDS_DATABASE` in `[error, data]`. ViteHub sent nothing.

## Why it happens

A Cloudflare Queue binding cannot deduplicate a send. ViteHub keeps each key in the Default Database for 24 hours and sends only when the key is new. The app has no Default Database, so ViteHub has nowhere to keep the key.

## Fix it

Add a Default Database, on D1 or Postgres, for example a D1 binding in `server/databases/default.ts`. Or remove `idempotencyKey` from the send and make the handler safe to repeat.

## Related

- [Queue enqueue options](/docs/queue/server-api#queue-enqueue-options)
- [Queue errors](/docs/queue/limits-and-errors#queue_idempotency_needs_database)
