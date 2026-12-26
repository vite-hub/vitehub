---
title: Starter template
description: Start a Vite and Nitro app that counts visits in KV. One command creates the app.
---

![Starter template with the server status, the number of visits in KV, and a button that records a visit.](/examples/starter-template.png)

Starter is the smallest ViteHub app: a Vite page, three API routes, and KV storage. Use it when you want to add the other primitives yourself.

## Create the app

You need Node.js 24.15 or newer.

::tabs{sync="package-manager"}
:::tabs-item{label="pnpm"}
```bash
pnpm create vitehub@latest my-starter --template starter
```
:::
:::tabs-item{label="npm"}
```bash
npm create vitehub@latest -- my-starter --template starter
```
:::
:::tabs-item{label="bun"}
```bash
bun create vitehub@latest my-starter --template starter
```
:::
::

The command downloads the template into a new folder, names the package after the folder, and installs the dependencies. Then start the app.

```bash
cd my-starter
pnpm dev
```

Open the URL that Vite prints. The button adds one to the visit count.

::copy-prompt
Create a ViteHub app from the Starter template. Run `pnpm create vitehub@latest my-starter --template starter --yes`. Open `server/api/visits.post.ts` first, and read `README.md` for the setup. To deploy, run `pnpm exec vitehub deploy --host cloudflare`. https://vitehub.dev/raw/templates/starter.md has the details.
::

## Open this file first

`server/api/visits.post.ts` reads the count from KV, adds one, and writes it back. `server/api/visits.get.ts` returns the count, and `src/main.ts` calls both routes from the page.

## Built with

- [KV](/docs/kv) keeps the visit count.

## Next step

Deploy the app.

```bash
pnpm exec vitehub deploy --host cloudflare
```

To use another host, pass its name, such as `--host vercel`. See the [README](https://github.com/vite-hub/vitehub/blob/main/templates/vite/starter/README.md) and the [source](https://github.com/vite-hub/vitehub/tree/main/templates/vite/starter).
