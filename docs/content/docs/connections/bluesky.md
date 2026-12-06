---
title: Bluesky
description: Connect a Bluesky account with an app password. Connections keeps the session, refreshes it, and gives typed XRPC calls.
navigation.order: 9
icon: i-lucide-at-sign
---

A Bluesky Connection signs in to a PDS with a handle and an app password. Connections keeps the session tokens, refreshes them, and sends them only to the PDS. Your code calls typed XRPC methods and never reads a token.

## Define the Connection

Set `connections: true` in `vitehub()`. Connections uses the app's database and `VITEHUB_CONNECTIONS_KEY`, which must both survive restarts. See [Connections setup](/docs/connections/get-started).

```ts [server/connections/bluesky.ts]
import { defineConnection } from 'vite-hub/connections'
import { bluesky } from 'vite-hub/connections/bluesky'

export default defineConnection({
  provider: bluesky({ handle: 'alice.bsky.social' }),
  access: { 'schedule:mentions': { read: true, write: ['atproto.repo.createRecord', 'atproto.repo.uploadBlob'] } },
})
```

| Option | Default | Meaning |
| --- | --- | --- |
| `handle` | required | The account handle. A string or a function, for example `() => useServerEnv().bluesky.handle`. Only this account can connect. |
| `service` | `https://bsky.social` | The PDS origin. Use `https`, or `http` for a loopback host. |
| `requests` | none | Pacing, retries, and a timeout for PDS requests. |

## Set the app password

Create an app password in the Bluesky settings. Do not use the account password. Pipe the app password to the CLI:

```sh
printf %s "$BLUESKY_APP_PASSWORD" | vitehub connections set-key bluesky
```

ViteHub signs in with `com.atproto.server.createSession`. When the session belongs to another handle, `set-key` fails with `CONNECTIONS_KEY_REJECTED`, names both handles, and stores nothing. `vitehub connections inspect bluesky` shows the handle and the DID. It never shows the password or the tokens.

## Reply to mentions

```ts
import { useConnection } from 'vite-hub/connections'

const { atproto, bsky } = useConnection('bluesky', { actor: 'schedule:mentions' })
const [error, page] = await bsky.notification.listNotifications({ reasons: ['mention'] })
if (error) throw error
for (const mention of page.notifications) {
  const post = { cid: mention.cid, uri: mention.uri }
  await atproto.repo.createRecord({
    requestBody: {
      collection: 'app.bsky.feed.post',
      record: { $type: 'app.bsky.feed.post', createdAt: new Date().toISOString(), reply: { parent: post, root: post }, text: 'Thanks!' },
      repo: 'did:plc:example',
    },
  })
}
```

`repo` is the DID that `inspect()` shows. The example treats each mention as the thread root. For a mention inside a thread, take `root` from the `reply.root` of the mention record.

| Method | XRPC method |
| --- | --- |
| `atproto.repo.createRecord`, `atproto.repo.deleteRecord` | `com.atproto.repo.*` |
| `atproto.repo.uploadBlob` | `com.atproto.repo.uploadBlob`. Send a `Blob`, `ArrayBuffer`, or `Uint8Array`. |
| `atproto.identity.resolveHandle` | `com.atproto.identity.resolveHandle` |
| `bsky.feed.getPosts` | `app.bsky.feed.getPosts` |
| `bsky.notification.listNotifications`, `bsky.notification.updateSeen` | `app.bsky.notification.*` |

`uploadBlob` cannot wait for an approval. An actor that needs approval for it gets `CONNECTIONS_DENIED`.

## Sessions and security

Connections refreshes the session before the access token expires, or when the PDS answers `ExpiredToken`. Refreshes run under the durable mutation lease, so many callers cause one `refreshSession`. When the refresh token is no longer valid, Connections signs in again with the sealed app password. If that fails, the Connection needs a new key.

The app password and the tokens go only to the `service` used at sign-in. If you change the service or handle, run `set-key` again before making calls. A call to another origin fails with `CONNECTIONS_ORIGIN_NOT_ALLOWED`. A redirect that leaves `service` drops the `authorization` header.

`vitehub connections revoke bluesky` ends the session at the original service and deletes the stored credential. Revoke the app password in the Bluesky settings too.
