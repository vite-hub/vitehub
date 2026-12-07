---
title: Sandbox ports
description: Reach a server that runs in a Sandbox with fetch(port, request) or expose(port), and see which drivers support ports.
navigation.title: Ports
navigation.order: 5
icon: i-lucide-plug
---

A process in a Sandbox can listen on a port. You reach it with `fetch(port, request)` or `expose(port)`. Both need a driver with `capabilities.ports`. Vercel, `trusted-host`, and Crabbox have it. Cloudflare and `container` do not, and their calls return `SANDBOX_OPERATION_UNSUPPORTED` with the reason.

## Send a request

`fetch(port, request)` sends a `Request` to a port and returns the `Response`. Only the path and the query of `request.url` are used, so the host name is a placeholder. A redirect is not followed. It needs `capabilities.fetch`.

```ts [server/api/preview.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useSandbox } from 'vite-hub/sandbox'

export default defineEventHandler(async () => {
  const sandbox = useSandbox('preview', { driver: { kind: 'vercel', ports: [3000] } })
  try {
    const server = "require('node:http').createServer((_, res) => res.end('ok')).listen(3000)"
    const [writeError] = await sandbox.files.writeFile('server.js', server)
    if (writeError) throw writeError
    const [spawnError] = await sandbox.spawn('node', ['server.js'])
    if (spawnError) throw spawnError
    for (let attempt = 0; attempt < 20; attempt++) {
      const [error, response] = await sandbox.fetch(3000, new Request('https://sandbox.local/health'))
      if (!error) return { status: response.status, body: await response.text() }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    throw new Error('The server did not start in 5 seconds')
  }
  finally {
    await sandbox.close()
  }
})
```

`spawn()` returns before Node listens, so the example tries the request again for a short time. On Vercel, declare the port in the driver options when the Sandbox opens. A port that is not declared fails with `SANDBOX_PORT_FAILED`.

## Get a URL

`expose(port, { protocol? })` returns a `URL` that reaches the port. `protocol` is `'http'`, `'https'`, or `'ws'`.

```ts [server/utils/preview-url.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function previewUrl(id: string) {
  const sandbox = useSandbox(id, { driver: { kind: 'vercel', ports: [3000] } })
  const [error, url] = await sandbox.expose(3000)
  if (error) throw error
  return url.href
}
```

The URL reaches a process that your code started, so treat it as public unless the driver says otherwise. Close the Sandbox when the preview ends.
