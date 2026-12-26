---
title: My Pull Requests template
description: Start a page of your public pull requests and issues, with a monthly recap by email. One command creates the app.
---

![My Pull Requests app showing contribution totals and a list of recent GitHub pull requests.](/examples/my-pull-requests.jpg)

My Pull Requests lists your public pull requests and issues on GitHub, GitLab, Codeberg, or Gitea. You can filter and sort them, follow an RSS feed, and get a recap by email every month. [prs.onmax.me](https://prs.onmax.me) runs it.

## Create the app

You need Node.js 24.15 or newer and pnpm 11. The template has its own repository and keeps the ViteHub versions that it pins.

::tabs{sync="package-manager"}
:::tabs-item{label="pnpm"}
```bash
pnpm create vitehub@latest my-pull-requests --template my-pull-requests
```
:::
:::tabs-item{label="npm"}
```bash
npm create vitehub@latest -- my-pull-requests --template my-pull-requests
```
:::
:::tabs-item{label="bun"}
```bash
bun create vitehub@latest my-pull-requests --template my-pull-requests
```
:::
::

The command downloads the template into a new folder, names the package after the folder, and installs the dependencies. Then start the app.

```bash
cd my-pull-requests
cp .env.example .env
pnpm dev
```

Before you start, set `FORGE_TOKEN`, `RECAP_FROM`, and `RECAP_TO` in `.env`. For GitHub, a fine-grained token with no special scopes is enough. `RECAP_FROM` and `RECAP_TO` are the sender and the recipient of the monthly email.

::copy-prompt
Create a ViteHub app from the My Pull Requests template. Run `pnpm create vitehub@latest my-pull-requests --template my-pull-requests --yes`. Open `app/pages/index.vue` first, and read `README.md` for the setup. To deploy, run `pnpm exec vitehub deploy --host cloudflare`. https://vitehub.dev/raw/templates/my-pull-requests.md has the details.
::

## Open this file first

`app/pages/index.vue` is the list of contributions with its filters. The data comes from the Sources in `server/sources`, and the monthly recap is the Workflow in `server/workflows/monthly-recap`.

## Built with

- [Sources](/docs/source) read pull requests and issues from the forge.
- [Collections](/docs/content/collections-and-sources)
- [Schedule](/docs/schedule) starts the recap every month.
- [Workflow](/docs/workflow) builds the recap.
- [KV](/docs/kv) keeps the recaps.
- [Email](/docs/email) sends the recap.

## Next step

Deploy the app.

```bash
pnpm exec vitehub deploy --host cloudflare
```

Choose a host in `nuxt.config.ts` and configure KV and Email for it first. The README gives the values that a deployment needs. See the [README](https://github.com/vite-hub/my-pull-requests#readme) and the [source](https://github.com/vite-hub/my-pull-requests).
