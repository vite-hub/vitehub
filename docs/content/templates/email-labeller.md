---
title: Email labeller template
description: Start a Gmail labeller that applies your rules first and asks a model for the rest. One command creates the app.
---

![Email labeller banner: labels new Gmail with your rules first and Jev for the rest.](/examples/email-labeller.svg)

Email labeller labels new Gmail Inbox messages. Your rules run first. When no rule matches, Jev, the classification model of TypeSafe, picks one of your labels. It starts in dry-run mode and changes nothing in Gmail until you turn that off.

## Create the app

You need Node.js 24.15 or newer, a Google Cloud project, and a [TypeSafe](https://typesafe.ai) API key or another gateway for Jev. The template has its own repository and keeps the ViteHub versions that it pins.

::tabs{sync="package-manager"}
:::tabs-item{label="pnpm"}
```bash
pnpm create vitehub@latest my-email-labeller --template email-labeller
```
:::
:::tabs-item{label="npm"}
```bash
npm create vitehub@latest -- my-email-labeller --template email-labeller
```
:::
:::tabs-item{label="bun"}
```bash
bun create vitehub@latest my-email-labeller --template email-labeller
```
:::
::

The command downloads the template into a new folder, names the package after the folder, and installs the dependencies. Then start the app.

```bash
cd my-email-labeller
cp .env.example .env
pnpm dev
```

The app has no pages. When the dev server runs, `/api/health` answers. The README gives the steps to create the Google OAuth client and the values that `.env` needs.

::copy-prompt
Create a ViteHub app from the Email labeller template. Run `pnpm create vitehub@latest my-email-labeller --template email-labeller --yes`. Open `labeller.config.ts` first, and read `README.md` for the setup. To deploy, run `pnpm run deploy`. https://vitehub.dev/raw/templates/email-labeller.md has the details.
::

## Open this file first

`labeller.config.ts` defines your labels, your rules, and the cleanup schedule. `server/agents/labeller.ts` gives them to the Agent.

## Built with

- [Agent Definitions](/docs/agents) define the Agent, which extends the `labeller` preset with your config.
- [Channels](/docs/channels) read new Inbox mail from Gmail.
- [Gateways](/docs/gateways) run Jev through TypeSafe, Vercel AI Gateway, or Cloudflare AI Gateway.
- [Schedule](/docs/schedule) polls every 5 minutes and cleans up every day.
- [KV](/docs/kv)

## Next step

Deploy the app.

```bash
pnpm run deploy
```

The main host is Cloudflare Workers. Run `pnpm vitehub provision run --host cloudflare` first. The README also gives the steps for Vercel and Docker. See the [README](https://github.com/vite-hub/email-labeller#readme) and the [source](https://github.com/vite-hub/email-labeller).
