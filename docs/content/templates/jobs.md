---
title: Jobs template
description: Start a Nuxt app that reviews your repositories every night in a Sandbox. One command creates the app.
---

![Jobs template with two repositories, the result of their last review, and a list of recent runs.](/examples/jobs-template.png)

Jobs reviews your repositories every night. It clones each repository, runs its test and lint scripts in a Sandbox, posts a GitHub commit status, and emails a digest.

## Create the app

You need Node.js 24.15 or newer. The Sandbox runs in Docker in development, so start Docker first.

::tabs{sync="package-manager"}
:::tabs-item{label="pnpm"}
```bash
pnpm create vitehub@latest my-jobs --template jobs
```
:::
:::tabs-item{label="npm"}
```bash
npm create vitehub@latest -- my-jobs --template jobs
```
:::
:::tabs-item{label="bun"}
```bash
bun create vitehub@latest my-jobs --template jobs
```
:::
::

The command downloads the template into a new folder, names the package after the folder, and installs the dependencies. Then start the app.

```bash
cd my-jobs
pnpm db:migrate
pnpm dev
```

Only the owner can use Jobs. Run `pnpm exec vitehub auth claim`, set `VITEHUB_ADMIN_CLAIM` in `.env` to the hash that it prints, restart, create an account, and enter the code. Jobs runs without any other key, and its Setup page shows what each key adds.

::copy-prompt
Create a ViteHub app from the Jobs template. Run `pnpm create vitehub@latest my-jobs --template jobs --yes`. Open `server/workflows/review.ts` first, and read `README.md` for the setup. To deploy, run `pnpm exec vitehub deploy --host cloudflare`. https://vitehub.dev/raw/templates/jobs.md has the details.
::

## Open this file first

`server/workflows/review.ts` is the review of one repository: check out, run the checks, write the report, and send the digest. Each step retries on its own. `server/schedules/nightly-review.ts` starts it every day at 03:00 UTC.

## Built with

- [Schedule](/docs/schedule) starts the review every night.
- [Queue](/docs/queue) starts one Workflow run for each repository.
- [Workflow](/docs/workflow) runs the steps of a review and retries each one.
- [Sandbox](/docs/sandbox) runs the tests in an isolated container.
- [Forge](/docs/forge) clones the repository and posts the commit status.
- [Realtime](/docs/realtime) shows steps and log lines live in the browser.
- [Email](/docs/email) sends the digest.
- [Database](/docs/database) keeps repositories, runs, and digests.
- [Auth](/docs/auth) limits the app to its owner.

## Next step

Deploy the app.

```bash
pnpm exec vitehub deploy --host cloudflare
```

The deploy creates the `jobs` D1 database and stops if a migration is pending. The README gives the command that applies it, and the steps for Docker and Vercel. See the [README](https://github.com/vite-hub/vitehub/blob/main/templates/nuxt/jobs/README.md) and the [source](https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/jobs).
