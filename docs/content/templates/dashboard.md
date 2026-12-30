---
title: Dashboard template
description: Run the ViteHub Dashboard template in your browser. First boot needs about 91 MiB, about 1 minute, a desktop browser, and about 5 GiB of memory.
tagline: ""
layout: playground
start: true
connect: [github, netlify, vercel]
env: { VITEHUB_ADMIN_CLAIM: "sha256:98fea783bb82b244f4dd2743cbb5cb5ff4d7c31ed4c193a3904472a672317938" }
examples:
  - { id: dashboard, label: Dashboard, group: Templates, description: "Collect feedback in a public form and read it in a team inbox. The app also includes a blog. The first run downloads about 91 MiB and takes about 1 minute. The tab uses about 5 GiB of memory. Sign up, then use the Preview path field to open /team-access and enter DEMO-OWNER.", dir: ../templates/nuxt/dashboard, open: server/auth.ts, preview: /, include: ["@emulators/ai", "@emulators/core"] }
---

## Before you open it

::agent-only
Use a desktop browser. The first run downloads about 91 MiB and takes about 1 minute. The tab uses about 5 GiB of memory.
::

The browser caches the dependencies, so the next start is faster. For a smaller example, try the [Playground](/playground).

## What runs

The [Dashboard template](https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/dashboard) is a Nuxt app. The editor opens `server/auth.ts`, which sets who can use the team routes. The inbox assistant uses the AI emulator in this demo, so you don't need a model key. Connect is for GitHub, Netlify, and Vercel.

## Unlock the team inbox

Only the team can open the inbox. Create an account on `/login`, then enter setup code `DEMO-OWNER` on `/team-access`. Your account gets the `admin` role, and `/dashboard` opens. This demo sets `VITEHUB_ADMIN_CLAIM` to the hash of that public code. Your own deployment makes a secret code with `vitehub auth claim`.

## Run it on your machine

**Run locally** gives you a `vitehub init --from` command to copy the app and your edits to a new folder. For a clean copy, run this command.

```sh
pnpm create vitehub@latest my-dashboard --template dashboard
```

With npm, run `npm create vitehub@latest -- my-dashboard --template dashboard`. With bun, run `bun create vitehub@latest my-dashboard --template dashboard`. Then open `server/auth.ts` first.

::copy-prompt
Create a ViteHub app from the Dashboard template. Run `pnpm create vitehub@latest my-dashboard --template dashboard --yes`. Open `server/auth.ts` first, and read `README.md` for the setup. To deploy, run `pnpm exec vitehub deploy --host cloudflare`. https://vitehub.dev/raw/templates/dashboard.md has the details.
::

## Next step

Deploy the app. The [README](https://github.com/vite-hub/vitehub/blob/main/templates/nuxt/dashboard/README.md#deploy) gives the variables that each host needs.

```sh
pnpm exec vitehub deploy --host cloudflare
```
