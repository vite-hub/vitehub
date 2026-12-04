# Setup

The app runs with no keys. Without an AI key, the AI emulator answers from the rules in `emulator.ts`. Each key turns on one more thing. The Setup page lists every key, what it turns on, and whether it is set. The descriptions come from `env.server` in `nuxt.config.ts`, or from the ViteHub package that reads the key.

## Inbox webhook

Sign the raw body with HMAC-SHA256 and the `INBOX_WEBHOOK_SECRET`, and send it in the `x-inbox-signature` header as `sha256=<hex>`. The assistant adds one line about the event to `notes/inbox.md`.
