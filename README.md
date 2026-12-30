<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme-banner-dark.png">
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/readme-banner-light.png">
    <img alt="ViteHub: the server layer for Vite apps. One route deploys to Cloudflare, Vercel, Netlify, Deno, and Node." src=".github/assets/readme-banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  The server layer for Vite apps. Databases, storage, queues, workflows, and more.<br>
  Use one API in your app and deploy it to your choice of cloud.
</p>

<p align="center">
  <a href="https://vitehub.dev">Website</a>
  ·
  <a href="https://vitehub.dev/docs/getting-started/first-server-primitive">First Server Primitive</a>
  ·
  <a href="https://vitehub.dev/docs">Docs</a>
</p>

[![npm version](https://comark-ui.onmax.me/badge.svg?source=npm-version&package=vite-hub)](https://npmx.dev/package/vite-hub)
[![npm downloads](https://comark-ui.onmax.me/badge.svg?source=npm-downloads&package=vite-hub&period=month)](https://npmx.dev/package/vite-hub)
[![license](https://comark-ui.onmax.me/badge.svg?label=license&value=Apache-2.0)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://comark-ui.onmax.me/badge.svg?label=docs&value=vitehub.dev)](https://vitehub.dev/docs)

## Server Primitives

Use each primitive alone, or use them together in one app.

<!-- primitives:start -->
<table>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/agents"><img src=".github/assets/primitives/agent.svg" alt="" height="24"><br><b>Agent</b></a><br>Portable automation</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/kv"><img src=".github/assets/primitives/kv.svg" alt="" height="24"><br><b>KV</b></a><br>State and cache</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/database"><img src=".github/assets/primitives/database.svg" alt="" height="24"><br><b>Database</b></a><br>Relational data</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/blob"><img src=".github/assets/primitives/blob.svg" alt="" height="24"><br><b>Blob</b></a><br>Files and uploads</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/queue"><img src=".github/assets/primitives/queue.svg" alt="" height="24"><br><b>Queue</b></a><br>Background jobs</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/workflow"><img src=".github/assets/primitives/workflow.svg" alt="" height="24"><br><b>Workflow</b></a><br>Durable orchestration</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/auth"><img src=".github/assets/primitives/auth.svg" alt="" height="24"><br><b>Auth</b></a><br>Users and sessions</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/schedule"><img src=".github/assets/primitives/schedule.svg" alt="" height="24"><br><b>Schedule</b></a><br>Recurring work</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/daemon"><img src=".github/assets/primitives/daemon.svg" alt="" height="24"><br><b>Daemon</b></a><br>Long-running work</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/workspace"><img src=".github/assets/primitives/workspace.svg" alt="" height="24"><br><b>Workspace</b></a><br>Persistent file trees</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/sandbox"><img src=".github/assets/primitives/sandbox.svg" alt="" height="24"><br><b>Sandbox</b></a><br>Isolated execution</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/env"><img src=".github/assets/primitives/env.svg" alt="" height="24"><br><b>Env</b></a><br>Typed configuration</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/logs"><img src=".github/assets/primitives/logs.svg" alt="" height="24"><br><b>Logs</b></a><br>Structured logs</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/analytics"><img src=".github/assets/primitives/analytics.svg" alt="" height="24"><br><b>Analytics</b></a><br>Page views and events</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/content"><img src=".github/assets/primitives/content.svg" alt="" height="24"><br><b>Content</b></a><br>Parse and search</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/source"><img src=".github/assets/primitives/source.svg" alt="" height="24"><br><b>Source</b></a><br>Read-only content</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/connections"><img src=".github/assets/primitives/connections.svg" alt="" height="24"><br><b>Connections</b></a><br>Connected accounts</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/gateways"><img src=".github/assets/primitives/gateways.svg" alt="" height="24"><br><b>AI Gateways</b></a><br>Model request routing</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/choices"><img src=".github/assets/primitives/choices.svg" alt="" height="24"><br><b>Choices</b></a><br>Text to choices</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/realtime"><img src=".github/assets/primitives/realtime.svg" alt="" height="24"><br><b>Realtime</b></a><br>Live collaboration</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/browser"><img src=".github/assets/primitives/browser.svg" alt="" height="24"><br><b>Browser</b></a><br>Browser operations</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/shell"><img src=".github/assets/primitives/shell.svg" alt="" height="24"><br><b>Shell</b></a><br>Command execution</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/channels"><img src=".github/assets/primitives/channels.svg" alt="" height="24"><br><b>Channels</b></a><br>Message delivery</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/web-push"><img src=".github/assets/primitives/web-push.svg" alt="" height="24"><br><b>Web Push</b></a><br>Notifications on phones and computers</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/email"><img src=".github/assets/primitives/email.svg" alt="" height="24"><br><b>Email</b></a><br>Transactional email</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/forms"><img src=".github/assets/primitives/forms.svg" alt="" height="24"><br><b>Forms</b></a><br>Visitor messages</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/flags"><img src=".github/assets/primitives/flags.svg" alt="" height="24"><br><b>Flags</b></a><br>Feature flags</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/payments"><img src=".github/assets/primitives/payments.svg" alt="" height="24"><br><b>Payments</b></a><br>One-time checkout</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/rate-limit"><img src=".github/assets/primitives/rate-limit.svg" alt="" height="24"><br><b>Rate Limit</b></a><br>Request budgets</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/quotas"><img src=".github/assets/primitives/quotas.svg" alt="" height="24"><br><b>Quotas</b></a><br>Plan limits per user</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/compress"><img src=".github/assets/primitives/compress.svg" alt="" height="24"><br><b>Compress</b></a><br>Smaller responses</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/cms"><img src=".github/assets/primitives/cms.svg" alt="" height="24"><br><b>CMS</b></a><br>Editable documents</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/i18n"><img src=".github/assets/primitives/i18n.svg" alt="" height="24"><br><b>i18n</b></a><br>App translation</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/comments"><img src=".github/assets/primitives/comments.svg" alt="" height="24"><br><b>Comments</b></a><br>Live page feedback</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/ui"><img src=".github/assets/primitives/ui.svg" alt="" height="24"><br><b>UI</b></a><br>Agent interfaces</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/sync"><img src=".github/assets/primitives/sync.svg" alt="" height="24"><br><b>Sync</b></a><br>Local table sync</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/device"><img src=".github/assets/primitives/device.svg" alt="" height="24"><br><b>Device</b></a><br>Stored browser reads</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/forge"><img src=".github/assets/primitives/forge.svg" alt="" height="24"><br><b>Forge</b></a><br>Git forge identity</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/webhooks"><img src=".github/assets/primitives/webhooks.svg" alt="" height="24"><br><b>Webhooks</b></a><br>Signed event delivery</td>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/mcp"><img src=".github/assets/primitives/mcp.svg" alt="" height="24"><br><b>MCP server</b></a><br>App MCP server</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><a href="https://vitehub.dev/docs/search"><img src=".github/assets/primitives/search.svg" alt="" height="24"><br><b>Search</b></a><br>Full-text search</td>
  </tr>
</table>
<!-- primitives:end -->

## Write once, deploy anywhere

```ts
// server/api/settings.get.ts
import { defineEventHandler } from "nitro/h3";
import { kv } from "vite-hub/kv";

export default defineEventHandler(async () => {
  const [error, settings] = await kv.get("settings");
  if (error) throw error;
  return settings;
});
```

This route does not change between hosts. The host selects the provider:

| Host       | KV                                                                          | Blob                  | Database                    |
| ---------- | --------------------------------------------------------------------------- | --------------------- | --------------------------- |
| Cloudflare | Workers KV                                                                  | R2                    | D1                          |
| Vercel     | Upstash Redis                                                               | Vercel Blob           | libSQL or D1 HTTP           |
| Netlify    | Upstash Redis                                                               | Netlify Blobs         | libSQL                      |
| Deno       | Deno KV                                                                     | S3-compatible         | libSQL                      |
| Node       | Postgres table, `fs-lite`, Upstash, or Redis with `kv: { driver: 'redis' }` | `fs` or S3-compatible | SQLite, libSQL, or Postgres |

Netlify and Deno are experimental. Support is different for each primitive. Read the [support matrix](https://vitehub.dev/docs/hosts/support-matrix) before you select a host.

## Get started

```bash
pnpm add vite-hub @vite-hub/kv nitro
pnpm add -D vite
```

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ host: "node", kv: true })],
});
```

Nitro serves the routes in `server/` and builds the output for your host. For a complete app, follow the [First Server Primitive](https://vitehub.dev/docs/getting-started/first-server-primitive) tutorial. It runs offline and needs no account.

If a coding agent writes your app, give it the docs through [Coding agents](https://vitehub.dev/docs/getting-started/coding-agents).

Requirements: Node.js 24.15 or newer, and Vite 8 or newer. Nuxt 5 does not install on Node.js 25, so with Nuxt use 24.15 or newer on 24.x, or 26 or newer. Hosts: `cloudflare`, `netlify`, `vercel`, `deno`, and `node`.

## Agents

Agents are one more primitive. Their Capabilities wrap the same primitives that your routes call, so a route can read the KV store that an Agent writes. Start with the [First Agent](https://vitehub.dev/docs/getting-started/first-agent) tutorial.

## Status

ViteHub is in active development and has not reached 1.0. Interfaces can change between 0.x releases, and security fixes land on `main` only. Pin your versions, and read [Prepare a production deployment](https://vitehub.dev/docs/hosts/production) before you serve traffic.

## Contributing

See [AGENTS.md](AGENTS.md) for the code map and checks. ViteHub uses the [Apache License 2.0](LICENSE). Report vulnerabilities through the [security policy](SECURITY.md).
