---
title: Dashboard template
description: Run the ViteHub Dashboard template in your browser. First boot needs about 91 MiB, about 1 minute, a desktop browser, and about 5 GiB of memory.
layout: playground
start: true
connect: [github, netlify, vercel]
env: { VITEHUB_ADMIN_CLAIM: "sha256:98fea783bb82b244f4dd2743cbb5cb5ff4d7c31ed4c193a3904472a672317938" }
examples:
  - { id: dashboard, label: Dashboard, group: Templates, description: "A team feedback hub with a public feedback form, a blog, and a team inbox. Sign up, then use the Preview path field to open /team-access and enter setup code DEMO-OWNER. Boot downloads about 91 MiB, takes about 1 minute, and uses about 5 GiB of memory.", dir: ../templates/nuxt/dashboard, open: server/auth.ts, preview: /, include: ["@emulators/ai", "@emulators/core"] }
---

## Before you open it

The Dashboard template is a full Nuxt app, so it is much larger than the examples in the [Playground](/playground).

- The first boot downloads about 91 MiB of dependencies and takes about 1 minute.
- Use a desktop browser. The tab uses about 5 GiB of memory while the app runs.
- The next boot is faster, because the browser keeps the downloaded dependencies.

## What runs

The app is the [Dashboard template](https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/dashboard) from the ViteHub repository. The editor opens `server/auth.ts`, which sets who can use the team routes. The inbox assistant uses the AI emulator in this demo, so you don't need a model key. Connect is for GitHub, Netlify, and Vercel.

## Unlock the team inbox

Only the team can open the inbox. Create an account on `/login`, then enter setup code `DEMO-OWNER` on `/team-access`. Your account gets the `admin` role, and `/dashboard` opens. This demo sets `VITEHUB_ADMIN_CLAIM` to the hash of that public code. Your own deployment makes a secret code with `vitehub auth claim`.

## Run it on your machine

Run locally gives one `vitehub init --from` command that copies the app and your edits to a new folder. You can also start a clean copy:

```sh
pnpm dlx vite-hub init my-dashboard --template dashboard
```
