---
title: CLI troubleshooting
description: "Find the cause and the fix of common vitehub CLI failures: missing namespaces, provider credentials, dev server lookup, and Agent Dev Loop errors."
navigation.title: Troubleshooting
navigation.order: 6
navigation.group: Deploy and operate
icon: i-lucide-life-buoy
---

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Unknown ViteHub CLI command` | The package plugin is missing or off. | Turn the feature on in the ViteHub options in `nuxt.config.ts` or `vite.config.ts`. |
| `Unknown Definition kind` | No active package has that kind. | Use a kind from the printed list, or turn on the package. |
| `Provision requires --host cloudflare\|vercel` | The host flag is misspelled, or the project host is not Cloudflare or Vercel. | Pass `--host cloudflare` or `--host vercel`. |
| `INTERNAL_DEV_SERVER_NOT_FOUND` | A command that calls the app has no `--url`, and no dev server of this project is running. The CLI never guesses `localhost:5173`. | Start the dev server, such as with `pnpm dev`, or pass `--url` with the app URL. |
| Provision fails before applying actions | Required host credentials are missing. | Run `wrangler login` or set `CLOUDFLARE_API_TOKEN`, and set `CLOUDFLARE_ACCOUNT_ID` for a login with several accounts. On Vercel, set `VERCEL_TOKEN`. |
| Provision dry-run reports no actions | A package plan skipped the provider lookup, because its read credentials are missing. | Set the provider credentials. `--dry-run` still blocks `apply()`. |
| Vercel Provision reports no resources for Blob | `VERCEL_PROJECT_ID` is missing, or the Blob store is not `vercel`. | Set the project id and the Vercel Blob driver, then run again. |
| Agent eval CLI is disabled | `agent.eval` or `agent.cli` turns off the eval runner. | Turn the option back on for local development. |
| Agent eval times out | The eval case, model call, or provider run takes longer than `agent.eval.testTimeout`. | Raise `agent.eval.testTimeout` in `nuxt.config.ts` or `vite.config.ts`, or make the case smaller. |
| Vite config fails to load a ViteHub plugin import | A new npm project loads `vite.config.ts` as CommonJS, but ViteHub packages are ESM-only. | Set `"type": "module"` in `package.json` or rename the config to `vite.config.mts`. |
| `No Compatible Vite Development Server found` | The dev server is not running, or `--url` has the wrong port. | Start Vite, then pass the dev server URL. |
| `CLI_R0005` from an operation command | No dev server wrote `.vitehub/dev-server.json`, and `VITEHUB_DEV_SERVER_URL` is not set. | Start the dev server (`nuxt dev` or `vite dev`) in this project, or pass `--url`. |
| `INTERNAL_R0025` from an operation command | The server at the URL runs another project. | Start the dev server (`nuxt dev` or `vite dev`) in this project, or pass the right `--url`. |
| `CLI_R0003: --template must be one of ...` for a template that the docs list | An older release ran. pnpm holds a release back for its first day, so `pnpm create vitehub@latest` can run the one before. | Run the release by its version, such as `pnpm create vitehub@0.17.1`. The [releases page](/releases) has the latest version. |
| `CLI_R0003: --url is the app URL, not the Console URL` | `--url` has a `/_vitehub` path. | Pass the app URL that the message names. The command adds the Console path. |
| `INTERNAL_R0024` from an operation command | The command could not reach the app, or the app refused the signature. | Start the dev server (`nuxt dev` or `vite dev`), or pass `--url` and set `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`. |
| `vitehub schedule run` fails with `SCHEDULE_DEFINITION_NOT_FOUND` | The name is not a Static Schedule Definition (a file with `cron` in `server/schedules/`), or the Console did not install it because `console.invoke` is off. | Pass the file name of a Schedule with `cron`, and keep `console.invoke` on. |
| `vitehub schedule run` fails with `SCHEDULE_MANUAL_RUN_DISABLED` | The Definition sets `manual: false`. | Remove `manual: false` from `defineSchedule()`. |
| `vitehub schedule run --at` fails with `SCHEDULE_INVALID_SCHEDULED_AT` | The time has no time zone or no time, or the day does not exist. | Pass an ISO 8601 date-time with `Z` or an offset, such as `2026-01-31T23:59:00Z`. |
| `Unknown Workspace Dev target` | The dev server did not find that Workspace. | Check the Workspace Definition name and that Workspace is on. |
| `Agent Dev Loop command requires workspace.mode: "write"` | A `!` command targeted an Agent without a writable Workspace. | Give the Agent `workspace: { mode: 'write' }`, or send a normal message. |
| Agent Dev Loop request times out | A streamed invocation sent no events before the inactivity timeout, or a Capability CLI or Workspace command passed its deadline. | Pass `--timeout <ms>`, or look at the stalled work. |
| `Agent Dev Loop --input must be a JSON object` | The `--input` value or file is not a JSON object. | Pass one object shaped for the selected Agent Trigger. |
