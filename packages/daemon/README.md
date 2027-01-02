# @vite-hub/daemon

[![npm version](https://img.shields.io/npm/v/@vite-hub/daemon)](https://npmx.dev/package/@vite-hub/daemon)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs/daemon)

`@vite-hub/daemon` runs long-running server work, such as a stream reader, on one server of a deployment at a time.

```sh
pnpm add vite-hub @vite-hub/daemon
```

A file in `server/daemons/` or a `*.daemon.ts` file turns Daemons on. The path is the name.

```ts
// server/daemons/reader.ts
import { defineDaemon } from "vite-hub/daemon";
import { setInterval } from "node:timers/promises";

export default defineDaemon<number>({
  async run({ signal, state }) {
    let count = (await state.get()) ?? 0;
    for await (const _ of setInterval(60_000, undefined, { signal })) {
      await state.set(++count);
    }
  },
});
```

## User reference

- [Daemon server API](https://vitehub.dev/docs/daemon/server-api) for `defineDaemon()`, restarts/backoff, `state.get()` / `state.set()`, `onStop()`, `instances`, `disabled()`, CLI commands, and [public imports](https://vitehub.dev/docs/daemon/server-api#public-imports).
- [Daemon hosts](https://vitehub.dev/docs/daemon/hosts) for Node/Docker leases (`vitehub_leases`, `vitehub_daemons`, `DAEMONS=false`), Cloudflare Durable Objects (`ViteHubDaemon`), Vercel Daemons (`vitehub prepare`, `VERCEL_OIDC_TOKEN_FILE`), and Netlify/Deno limits.
- [Daemon limits and errors](https://vitehub.dev/docs/daemon/limits-and-errors) for 64 KB state limits, shutdown timing, and `DAEMON_*` codes.

## Contributor contracts

- **Contributed Daemons**: A ViteHub Vite plugin can add a Daemon from its `vitehub.daemons(context)` hook, returning `{ name, definition: { module }, reason? }` entries where `module` is an absolute file path with a default export Daemon. Contributed Daemons run, show, and restart like files in `server/daemons/`; a name collision with a file fails with `DAEMON_DEFINITION_INVALID` (for example, `@vite-hub/agent` adds `discord-gateway/<channel>` for a `discord()` Channel with an `on.mention` handler).
- **Cloudflare runtime subpath**: `@vite-hub/daemon/cloudflare` exports the runtime for generated Cloudflare Workers and Daemon Durable Objects. On Cloudflare, a disabled Daemon skips startup and does not reschedule alarms.
