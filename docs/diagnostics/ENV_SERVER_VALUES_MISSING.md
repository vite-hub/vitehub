---
description: "Fix ENV_SERVER_VALUES_MISSING in ViteHub. A built server started without a required Server Env value. Set the variables that the warning names."
seo.title: "ENV_SERVER_VALUES_MISSING: Server Env unset"
---

A built server logs one `ENV_SERVER_VALUES_MISSING` warning when it starts. The warning names each required Server Env value that has no value and no default, and the host variables that can supply it. The server still starts.

```txt
[ENV_SERVER_VALUES_MISSING] The server started without these required Server Env values: env.server.github.token (set VITEHUB_GITHUB_TOKEN or GITHUB_TOKEN), env.server.stripe.key (set VITEHUB_STRIPE_KEY or STRIPE_KEY). Every `useServerEnv()` and `loadServerEnv()` call fails with ENV_REQUIRED_MISSING until they are set, also when the code reads another value.
├▶ fix: Set each variable that the message names where the server runs: ...
╰▶ see: https://vitehub.dev/docs/env/diagnostics/env_server_values_missing
```

## Why it happens

Server Env checks every declared value together. While one required value is missing, each `useServerEnv()` and `loadServerEnv()` call throws `ENV_REQUIRED_MISSING`, also in a route that reads another value. The warning tells you at start, not at the first request.

Node, Vercel, Netlify, and Deno check when the server starts. Cloudflare gives a Worker its bindings with each request, so the first request of each isolate checks. `vite dev` does not check. Values from `env.provider()` are not read: `loadServerEnv()` reports them.

## Fix it

Set each variable that the warning names where the server runs:

| Host | Where |
| --- | --- |
| Node | The shell or the process manager that runs `node .output/server/index.mjs`. The built server does not read `.env`: use `node --env-file=.env .output/server/index.mjs`. |
| Cloudflare | `wrangler secret put GITHUB_TOKEN`. For `wrangler dev`, put `.dev.vars` in the app root. If you pass `--config .output/server/wrangler.json`, put `.dev.vars` in `.output/server` instead. |
| Any linked host | `vitehub env push --stage production` sets the host variables from the shell and the stage's `.env` files with the host CLI. |

If the app can run without the value, declare it with `optional: true`:

```diff [vite.config.ts]
 env: {
   server: {
-    github: { token: env({ secret: true }) },
+    github: { token: env({ secret: true, optional: true }) },
   },
 },
```

## Check the fix

Run `vitehub env check --stage production`. It exits with `1` while a required value is missing. Then start the server again: it logs no warning.

## Related

- [Read Server Env](/docs/env/server-api)
- [Env options](/docs/env/configure)
