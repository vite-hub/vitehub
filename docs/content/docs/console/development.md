---
title: Run the Console locally
description: Open the Console on your Vite or Nuxt development server, inspect your project, and control access before you share the server.
navigation.title: Development server
navigation.order: 39
navigation.group: Reference
icon: i-lucide-laptop
---

Start your Vite or Nuxt app with its usual dev command, such as `pnpm dev`. Open the **Console** URL in the terminal. For an app at `http://localhost:3000`, open `http://localhost:3000/_vitehub/console/`.

`vite-hub` includes the Console files, so you can open it offline after installation. You need no ViteHub account, deployment, or second server. Operations run on your app and use its configured providers, which may need a network connection.

## Inspect your project

Open a [section](/docs/console/sections) for a feature your app uses. For example, open **KV** to inspect keys. You can also add a [Console app](/docs/console/console-apps) to list orders or review sign-ups. Its Vue pages call the same [operations](/docs/console/operations) as the CLI.

- With Nuxt `app.baseURL` or Vite `base` set to `/portal/`, open `/portal/_vitehub/console/`.
- `/_vitehub` still opens the [configured Console or page tools](/docs/console/site-access#open-the-console-from-the-app).
- Omit `console` to use the local Console and CLI on this machine only. Set `console: false` to disable both the page and the Operations endpoint.

A production build excludes the local page. To give your team access, [link a deployed app](/docs/console/get-started#link-a-deployed-app).

## Turn off signatures in development

::copy-prompt
Allow unsigned calls only in local development: keep production settings and existing Console options, enable the Console there if needed, and test an unsigned read the local policy allows. Follow https://vitehub.dev/docs/console/development#turn-off-signatures-in-development
::

With `console: true` or an options object, the local page and unsigned calls work on this machine while the server has no `VITEHUB_CONSOLE_KEY_<NAME>`. Your [`console.authorize` policy](/docs/console/access) applies to the page, its files, and each operation. If your policy allows KV reads, try this command.

```bash [Terminal]
pnpm vitehub kv list
```

With a key and the default signature check, the terminal omits the local link and the browser gets `401`. Use the [signed CLI](/docs/console/signed-requests#sign-calls-to-a-development-server). You can also set `console.auth` to `false` in development only, without replacing the other Console options. A production build refuses it.

The dev server prints a warning at startup when it listens beyond loopback, as with `--host`. An unsigned operation call must come from the app origin or send `x-vitehub-console: 1` with no `Origin` header. Otherwise it gets `403` with `CONSOLE_ORIGIN_REJECTED`, so browsers on other origins cannot call it.

## Only this machine

While the endpoint takes unsigned calls, a request gets `403` with `CONSOLE_LOOPBACK_ONLY` when one of these checks fails. The `vitehub` CLI on this machine passes them.

| Check | Refused when |
| --- | --- |
| `Host` | It is not `localhost`, a `.localhost` name, `127.0.0.1` or `[::1]`. |
| Peer address | It is not loopback, on hosts that expose it. |
| Forwarding headers | Any of `Forwarded`, `Via`, `X-Forwarded-*`, `X-Real-IP`, `True-Client-IP`, `X-Client-IP`, `X-Cluster-Client-IP`, `CDN-Loop`, `CF-*`, `Fly-Client-IP`, `Fastly-Client-IP`, `X-Vercel-Forwarded-For`, `Ngrok-*` or `Tailscale-*` is present. |

## Share a development server

::copy-prompt
Enable the Console, keep its options except `console.auth`, and set a `VITEHUB_CONSOLE_KEY_<NAME>` to require signed calls before I share this dev server. Follow https://vitehub.dev/docs/console/development#share-a-development-server
::

A tunnel or reverse proxy on this machine, such as `cloudflared`, `ngrok`, `tailscale serve`, `ssh -R` or Caddy, also connects from `127.0.0.1`, and an unsigned dev server trusts whoever reaches it. To share one, enable `console: true` or keep your existing Console options without `console.auth`. Set a `VITEHUB_CONSOLE_KEY_<NAME>` on it so it takes only [signed calls](/docs/console/signed-requests#sign-calls-to-a-development-server).

::warning
A forwarder that copies raw TCP bytes, such as `ssh -R` or `tailscale serve --tcp`, adds no header, so ViteHub cannot tell its requests from yours. Only signed calls protect a dev server behind one.
::

## The development user

```ts fragment
context.user = { id: 'local', name: 'You' }
```

In development, unsigned operations that request a user get this local identity. Production builds never add it.

> [!NOTE]
> The Content editor still checks your [Content access policy](/docs/content/configure#access). With `authorize: 'console'`, the local developer can edit and publish within the Content permissions that `console.authorize` grants. Agents do not inherit this access. A deployed app requires a signed Console member. The [Content CLI](/docs/content/cli#publish) skips this policy for unsigned calls to the local dev server.
