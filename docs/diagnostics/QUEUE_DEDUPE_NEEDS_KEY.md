---
description: "Fix QUEUE_DEDUPE_NEEDS_KEY in ViteHub. A Queue send has dedupeFor and no idempotencyKey."
seo.title: "QUEUE_DEDUPE_NEEDS_KEY"
---

`useQueue(name).send(payload, { dedupeFor })` returns `QUEUE_DEDUPE_NEEDS_KEY` in `[error, data]`. ViteHub sent nothing.

## Why it happens

`dedupeFor` sets how long an `idempotencyKey` holds. The key is missing or empty, so there is nothing to hold.

## Fix it

Add an `idempotencyKey` that names the work, such as `capture:example.com`. Or remove `dedupeFor`.

```ts [server/utils/capture.ts] fragment
await useQueue('capture').send({ host }, { idempotencyKey: `capture:${host}`, dedupeFor: '24h' })
```

## Related

- [Hold a key for a window](/docs/queue/server-api#hold-a-key-for-a-window)
- [Queue errors](/docs/queue/limits-and-errors)
