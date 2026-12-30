---
title: Migrate an app with codemods
description: Preview the edits of every codemod that applies to your app, apply them, and work through the follow-ups in the report.
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

In this tutorial, you run the codemods on an app, read the report, and finish the manual follow-ups. At the end, the app runs on ViteHub.

> [!NOTE] Before you start
> The codemods run on Node.js 22.12 or newer. The migrated app needs Node.js 24.15 or newer for `vite-hub`, and the report says so when your shell runs an older Node.js. Commit your work first so `git diff` shows every edit the codemods make.

## Preview and apply the edits

Run the command in your app folder with `--dry-run` to print the combined diffs and report without writing, then run it again without `--dry-run` to apply edits (pass a folder path such as `./apps/web` as the first argument to target another directory, or pass a codemod name such as `nuxt-better-auth` to run only one; `--help` lists all codemods):

```bash [Terminal]
npx @vite-hub/codemods --dry-run
npx @vite-hub/codemods
```

The codemods run one after another, so each one sees the edits of the ones before it. A codemod that cannot migrate the app changes nothing and says why, while the others still run.

## Read the report

The report has one part for each codemod that ran:

- Why it ran, such as a module listed in `nuxt.config.ts`, and what it changed.
- The files it changed.
- A numbered list of manual follow-ups, with `file:line` where it applies.
- Notes that need no action in a specific file.
- Commands to run next, such as an install.

Do each follow-up, then run the commands from the report. The codemods do not install packages. Codemods that add `vite-hub/nuxt` require Nitro 3 (Nuxt 4.7 with `nitro`, or Nuxt 5; `--nuxt-nightly` moves an older Nuxt to Nuxt 5); see [How a migration runs](/docs/codemods/reference#how-a-migration-runs). Nuxt 5 stops auto-importing Nitro helpers like `defineEventHandler` in server code; set `experimental: { nitroAutoImports: true }` to keep them, or import them as the Nuxt 5 build error lists.

## Check the result

See [Exit codes](/docs/codemods/reference#exit-codes) for status `0` and `1`, then run `pnpm build` and `pnpm test`. Next, see [Move from a Nuxt module](/docs/codemods/nuxt-modules) for what each module codemod changes.
