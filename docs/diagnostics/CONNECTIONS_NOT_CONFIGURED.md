---
description: Recover from a missing or invalid Connections key, a missing Database, or an unsupported operation.
---

## How to fix it

- **No encryption key:** Create a key with `openssl rand -base64 32`. Set `VITEHUB_CONNECTIONS_KEY` in `.env` or as a secret on your host, then restart the server.
- **Invalid encryption key:** Correct the invalid entry in `VITEHUB_CONNECTIONS_KEY` or `VITEHUB_CONNECTIONS_KEYS`. Each entry must encode 32 bytes as base64 or hex. Separate entries in `VITEHUB_CONNECTIONS_KEYS` with commas and keep the current key first. Keep the keys that decrypt stored tokens, then restart the server.
- **No Database:** Build with `vitehub()` or `vite-hub/nuxt` to enable the Database for Connections. For a custom store, call `setConnectionsRuntimeConfig({ definitions, store })` with your Connection Definitions and store.
- **Unsupported operation:** Use the default Database-backed Connections runtime. If you keep a custom runtime, make sure its store supports the operation. Key rotation needs `rotate()`, and token updates need revisions and atomic mutation leases. Env Bridge revocation needs the leased token revision. ChatGPT plan usage and credential transfer need a Connections runtime that implements those operations.
