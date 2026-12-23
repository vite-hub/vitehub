---
title: Build and deploy
description: Create a ViteHub app, build it for Cloudflare, check the Worker, and deploy it to a live URL.
navigation.order: 7
icon: i-lucide-cloud-upload
---

Create a new app, build it for Cloudflare Workers, and open it at a live URL. This page uses Cloudflare because you can deploy there without an account first. For another host, see [Deploy to another host](#deploy-to-another-host).

## Before you start

- Node.js 24.15 or newer, and pnpm. See [Installation](/docs/getting-started/installation#prerequisites).
- A Cloudflare account. Without one, you can make a temporary deploy that you claim later.

## Create the app

Run the create command.

```bash [Terminal]
pnpm create vitehub@latest my-app --host cloudflare --features "" --yes
```

It creates a Vite app in `my-app` with `host: "cloudflare"` and installs the packages. `--features ""` selects no features, and `--yes` skips the confirm question. The app has one route, `server/api/health.get.ts`, which returns `{"ok":true}`. The command ends with `Created ... my-app for cloudflare.` and the next steps.

Open the app folder.

```bash [Terminal]
cd my-app
```

## Install Wrangler

Wrangler is the Cloudflare CLI. ViteHub uses it to find your login and to deploy.

```bash [Terminal]
pnpm add -D wrangler
```

pnpm adds `wrangler` to `devDependencies`. The create command already set the `esbuild` and `workerd` build scripts in `pnpm-workspace.yaml`, so pnpm 11 and later do not stop with `ERR_PNPM_IGNORED_BUILDS`. For an app that you made another way, see [Install Wrangler](/docs/hosts/cloudflare#install-wrangler).

## Build the Worker

```bash [Terminal]
pnpm build
```

The build uses the `cloudflare-module` preset. It writes the Worker and its `wrangler.json` to `.output/server`. The last lines suggest `npx nitro deploy --prebuilt`. Skip that command: `vitehub deploy` below also creates the resources that your features need. You do not write a Wrangler config yourself. See [Do not write a Wrangler config](/docs/hosts/cloudflare#do-not-write-a-wrangler-config).

## Check the Worker without uploading

```bash [Terminal]
pnpm wrangler deploy --dry-run
```

Wrangler finds `.output/server/wrangler.json` from the app folder. It lists the Worker modules, the total upload size, and the `ASSETS` binding, then ends with `--dry-run: exiting now.` It uploads nothing and needs no login. Fix any error here before you deploy.

## Deploy

Sign in to Cloudflare. Wrangler opens your browser to approve the login.

```bash [Terminal]
pnpm wrangler login
```

Deploy the app.

```bash [Terminal]
pnpm vitehub deploy
```

`vitehub deploy` creates the Cloudflare resources that the app needs, builds the app again, and runs the deploy command that the build wrote. This app has no features, so it creates no resources. It asks before it creates or changes one. It ends with the live URL:

```txt [Output]
Deployed my-app to cloudflare: https://my-app.<your-subdomain>.workers.dev
```

The first deploy also writes `.vitehub/link.json`, so the next deploy goes to the same Worker. See [Deploy from your machine](/docs/cli/project#deploy-from-your-machine) for the flags.

**No Cloudflare account yet?** Skip `wrangler login` and run `pnpm vitehub deploy --temporary`. It prints the URL and a claim link. Claim the Worker within 60 minutes, or Cloudflare deletes it. Do not share the claim link.

## Open the live URL

Request the health route on the URL that the deploy printed.

```bash [Terminal]
curl https://my-app.<your-subdomain>.workers.dev/api/health
```

The route returns the same JSON as in development.

```json [Output]
{"ok":true}
```

Your app is live.

## Add a feature

Turn on a feature with `vitehub add`, for example `pnpm vitehub add kv --yes`. The next build adds its binding to `wrangler.json`, and the next `vitehub deploy` creates the KV namespace first. Each feature's Hosts page lists what it needs on Cloudflare. Read [Production](/docs/hosts/production) before you connect real data.

## Deploy to another host

The same app runs on other hosts. Set `host` in `vite.config.ts`, then follow the guide for [Vercel](/docs/hosts/vercel), [Netlify](/docs/hosts/netlify), [Deno](/docs/hosts/deno), or [Node](/docs/hosts/node-self-hosted). The [Hosts overview](/docs/hosts) explains each host and the default provider for each feature. The [Cloudflare guide](/docs/hosts/cloudflare) has the details of this page.

In Nuxt, use the [Nuxt module](/docs/frameworks/nuxt). To configure the server build yourself, see the [Vite](/docs/frameworks/vite) or [Nitro](/docs/frameworks/nitro) guide.

## Inspect your app while you build

The [development tools](/docs/development) show the Definitions that ViteHub finds and the output it generates. Use the [CLI](/docs/cli) or the [Console](/docs/console) at [console.vitehub.dev](https://console.vitehub.dev), which opens your deployed apps from one place. See [Troubleshooting](/docs/development/troubleshooting) when an integration or provider fails. The [shared reference](/docs/reference) covers configuration, import paths, file conventions, runtime events, and diagnostics.
