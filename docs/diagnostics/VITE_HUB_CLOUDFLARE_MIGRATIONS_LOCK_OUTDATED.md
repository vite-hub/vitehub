---
description: Record new Cloudflare Durable Object migration tags before you deploy from CI.
---

A CI build cannot add tags to `vitehub.lock.json`. The next clean checkout would not have those tags and could put a new migration before a tag that Wrangler already applied.

## Fix it

If the Worker is already deployed and has no lock file, copy the tags from the last successful deploy's Wrangler config. Preserve the order for the top-level list and each named environment. Then run the Cloudflare build locally and commit the updated lock file before you deploy.

For a new Worker, run the Cloudflare build locally and commit the generated lock file. See [Durable Object migration order](/docs/frameworks-hosts/cloudflare#durable-object-migration-order).
