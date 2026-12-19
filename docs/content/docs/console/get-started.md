---
title: Open your app in the Console
description: Inspect your local app in the browser, then link a deployment to console.vitehub.dev with one public key.
navigation.title: Get started
navigation.order: 2
navigation.group: Start
icon: i-lucide-rocket
---

Run your Vite or Nuxt app with `pnpm dev`. Open the **Console** link in the terminal. The [local Console](/docs/console/development) runs on your app's dev server at `/_vitehub/console/` without a ViteHub account.

## Choose the console option

| `console` | Development server | Production build |
| --- | --- | --- |
| Not set | Local Console and Operations endpoint on this machine only. | No Console endpoint. |
| `false` | No local page or Operations endpoint. | No Console endpoint. |
| `true` or an object | Your access policy applies. The local page requires unsigned access. | Signed Operations endpoint. The build rejects `auth: false`. |

## In development

The [CLI](/docs/cli) and local Console call the same Operations endpoint. For example, with KV enabled, compare the keys in **KV** with the output of `pnpm vitehub kv list`.

## Link a deployed app

::copy-prompt
Set `console: true` only if the Console is off; keep existing options, configure the linked origin on Node, and deploy with `vitehub deploy`. Follow https://vitehub.dev/docs/console/get-started#link-a-deployed-app
::

Set `console: true` to enable the Operations endpoint in production. Keep any existing options, including `authorize`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    console: true,
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    console: true,
  })],
})
```
:::
::

On Node, signed requests need the public origin of the app. Use the scheme, host, and port of the URL you link, without its base path. For example, use `https://app.example.com` for `https://app.example.com/portal`. Keep an existing `publicUrl` or `VITEHUB_PUBLIC_URL` setting that already matches. Otherwise, set `publicUrl` in the ViteHub config, or set `VITEHUB_PUBLIC_URL` on the host if the build does not set `publicUrl`.

Then sign in once and deploy:

```bash [Terminal]
pnpm vitehub login
pnpm vitehub deploy
```

`vitehub deploy` links the deployed URL in your team, sets the key of the link on the host, checks the connection, and prints the Console page of the app. A second deploy keeps the same link. See [Link the app in the Console](/docs/cli/project#link-the-app-in-the-console).

### Link from the Console

If the app is not deployed yet, enable `console: true` and use your [host's deployment steps](/docs/hosts) instead of `vitehub deploy`. In the Console team that should own the link, enter the deployed URL in **Get started**, or use **+** next to **Apps**. Set the variable that the Console shows on your server, deploy again through your host, and select **Check connection**:

```txt
VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC=<public key>
```

After deploying through your host, you can also link with `vitehub apps link <url>` or the `link_app` tool of the [Console MCP](/docs/console/mcp).

The Console names each app by the **Name** that you give it when you link it. Without one, it uses the name that the app reports, from its `package.json`. Owners and admins can rename an app from the menu of its row on Home.

The Console keeps the private key of each link encrypted and [signs](/docs/console/signed-requests) every call with it. Your app and the browser never see it. Each link has its own variable, so the app can keep other keys beside it, such as the key of the CLI.

On the Node.js host, set `VITEHUB_PUBLIC_URL` on the server and restart it, or set `vitehub({ publicUrl })` and build again. Use the app origin (scheme, host, and port), without the base path. See [Link the server in the Console](/docs/hosts/node-self-hosted#link-the-server-in-the-console).

console.vitehub.dev calls your app over HTTPS from the internet, and it refuses private addresses, such as `localhost` and `10.0.0.8`. To link an app on your computer or network, put it behind an HTTPS tunnel and link the tunnel URL, or run a [self-hosted Console](#self-host-the-console) on the same network with `VITEHUB_CONSOLE_ALLOW_PRIVATE=true`. The app still needs HTTPS unless the Console can reach it over loopback, such as `http://127.0.0.1:3000`.

When your app uses a base path from Nuxt `app.baseURL` or a root-relative Vite `base`, every Console route moves under it. With `base: '/portal/'`, the endpoint is `/portal/_vitehub/rpc` and you link `https://app.example.com/portal`.

::note
The Console does not turn on [Comments](/docs/comments). Add `server/comments.ts` or set `comments: true` to get the Comments section. To limit who can use each section, see [Console access](/docs/console/access).
::

### Move an app to Trash

Choose **Move to Trash** in the actions of the app on the **Apps** page, or run `vitehub apps archive <id>`. The app leaves the lists of the team, and the Console sends it no call. The site keeps running. An owner or admin can restore the app from **Trash** in the sidebar, with its key and its hosted comments.

To remove the app for good, open **Trash** and choose **Delete forever**. This deletes the key of the link and the hosted comments of the app. See [Trash operations](/docs/console/account/trash).

Then remove the `VITEHUB_CONSOLE_KEY_*` variable for that link from the host. If no Console key remains in the deployment, set `console: false` in `vitehub()` before you build again. Then run `vitehub deploy --no-console` so the CLI does not link the app again.

## Teams and members

If someone invited you, open the invitation link, sign in and accept. The Console opens the team's **Apps** page. You do not need a personal team.

Otherwise, sign in with GitHub or a passkey. If you have no team, choose **Just me** to create a team named Personal or **Create a team** to give it a name and an optional logo. You can create more teams and invite people under **Members**.

If you manage an empty team, choose **Copy prompt** and paste it into your coding agent. Sign in and confirm your team before you link the first app. You can also choose **Link an app manually** or **Skip to dashboard**. On later visits, use **Copy setup prompt** on the **Apps** page.

**Settings** holds your name, GitHub sign-in, and passkeys. Invitations are links that you send yourself, because the Console sends no email.

## Self-host the Console

The Console is the [`@vite-hub/console`](https://github.com/vite-hub/vitehub/tree/main/packages/console) package. It runs on Node.js with SQLite, on Cloudflare Workers with D1, or on Vercel with hosted libSQL, and its README covers how to build, configure, and deploy it. To run it from the published Docker image, follow [Self-host the Console](/docs/console/self-host).

Set `console.url` in the app to the origin of your Console. `/_vitehub`, the Console links of the app, Site access visits that start on the app, the Console segment of the Comments pill, and `vitehub` CLI commands that run in the app folder then go to your Console and not to `https://console.vitehub.dev`. Guest invites and phone links return to the Console that issued them:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    console: { url: 'https://console.example.com' },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    console: { url: 'https://console.example.com' },
  })],
})
```
:::
::

The value must be an `https://` origin without a path. `http://localhost` is allowed for a Console on your computer. The build fails with [`VITE_HUB_B0004`](/docs/development/diagnostics/vite_hub_b0004) for other values.

If the app was built with `console: true` or a `console` options object without `url`, set `VITEHUB_CONSOLE_URL` on the app's server to use a self-hosted Console without rebuilding the app. This variable selects the Console origin; it does not enable `/_vitehub/rpc`. It takes the same values as `console.url`. An invalid value fails with `RUNTIME_CONSOLE_URL_INVALID`. A `console.url` in the build wins.

If the build injects the Hosted Comments loader into prerendered pages, set `console.url` at build time. Those pages already contain the Console origin, so a deployment-time variable cannot change it.

If the app uses an origin list in its Content Security Policy, [allow the new Console origin in `script-src`](/docs/console/site-access#content-security-policy).
