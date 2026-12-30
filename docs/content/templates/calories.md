---
title: Calories template
description: Start a meal journal that logs meals from Telegram messages, photos, or voice notes. One command creates the app.
---

Calories is a meal journal. You send a message, a photo, or a voice note to a Telegram bot, and an Agent saves the meal with its calories and protein. A dashboard shows each day. The estimates are experimental and can be wrong.

## Create the app

You need Node.js 24.15 or newer, an [OpenRouter](https://openrouter.ai) key, and a Telegram bot token. The template has its own repository and keeps the ViteHub versions that it pins.

::tabs{sync="package-manager"}
:::tabs-item{label="pnpm"}
```bash
pnpm create vitehub@latest my-calories --template calories
```
:::
:::tabs-item{label="npm"}
```bash
npm create vitehub@latest -- my-calories --template calories
```
:::
:::tabs-item{label="bun"}
```bash
bun create vitehub@latest my-calories --template calories
```
:::
::

The command downloads the template into a new folder, names the package after the folder, and installs the dependencies. Then start the app.

```bash
cd my-calories
cp .env.example .env
pnpm db:migrate
pnpm dev
```

Add `OPENROUTER_API_KEY`, `TELEGRAM_TOKEN`, and your numeric `TELEGRAM_ALLOWED_USER_ID` to `.env` before you start. Open `http://localhost:3000/dashboard` for the dashboard.

::copy-prompt
Create a ViteHub app from the Calories template. Run `pnpm create vitehub@latest my-calories --template calories --yes`. Open `server/agents/calories/agent.ts` first, and read `README.md` for the setup. To deploy, run `pnpm run deploy`. https://vitehub.dev/raw/templates/calories.md has the details.
::

## Open this file first

`server/agents/calories/agent.ts` defines the Agent: its Telegram Channel, its models, its Capabilities, and its reply hooks. The rules for estimates are in `server/agents/calories/instructions.md`.

## Built with

- [Agent Definitions](/docs/agents) define the Agent that reads each meal.
- [Channels](/docs/channels) receive the Telegram messages.
- [Database](/docs/database) keeps the meals and the run history.
- [Blob](/docs/blob) keeps the photos and their previews.

## Next step

Deploy the app.

```bash
pnpm run deploy
```

The template deploys to Cloudflare Workers, D1, and R2. Run `pnpm provision:cloudflare` and `pnpm db:migrate:remote` first. The README gives the variables and the Telegram webhook commands. See the [README](https://github.com/vite-hub/calories#readme) and the [source](https://github.com/vite-hub/calories).
