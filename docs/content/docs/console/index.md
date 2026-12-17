---
title: ViteHub Console
description: Inspect your app on its development server or open deployed apps with your team at console.vitehub.dev.
navigation.title: Overview
navigation.order: 1
navigation.group: Start
icon: i-lucide-monitor-dot
---

Start your Vite or Nuxt development server and open the [local Console](/docs/console/development) at `/_vitehub/console/`. Inspect the Agents, KV keys, Blob objects, and other data your app uses. After deployment, your team can open linked apps at [console.vitehub.dev](https://console.vitehub.dev).

These clients use the same Operations endpoint on your app.

| Client | Use it to |
| --- | --- |
| Console | Browse sessions, data, and Definitions, and edit Content. |
| [`vitehub` CLI](/docs/cli) | Run the same actions from a terminal or CI, also against a dev server. |
| [ViteHub MCP](/docs/console/mcp) | Let a coding agent run actions with your Console account. |

Every action is an **operation** like `kv.list` or `content.publish`. An operation you define becomes a Console action, a CLI command, and an MCP tool at once.

## The routes of your app

| Route | Use |
| --- | --- |
| `GET /_vitehub/console/` | The Console page on the development server only. |
| `POST /_vitehub/rpc/<operation>` | The Operations endpoint. Each request calls the operation that the path names. Deployments require [signed requests](/docs/console/signed-requests). |
| `GET /_vitehub/site` | Takes the signed tokens of the Console in the browser: [Site access](/docs/console/site-access#how-the-app-checks-a-visit), [impersonation, and Content preview](/docs/console/site-access#impersonation-and-content-preview). |

The build includes routes and server code only for the sections your app turns on, so an app without Agents has no Agent routes.

::warning
Console data can hold user prompts, model output, tool activity, Blob metadata, and KV values. Protect the endpoint before deploying to a production URL. See [Console access](/docs/console/access).
::

## Next steps

| Page | Read it to |
| --- | --- |
| [Get started](/docs/console/get-started) | Open the local Console and link your deployed app. |
| [Sections](/docs/console/sections) | See what each section shows and changes. |
| [Agents in the Console](/docs/console/agents) | Start, inspect, and cancel Agent sessions. |
| [Operations](/docs/console/operations) | Add custom actions to the Console, CLI, and MCP. |
| [Limits and errors](/docs/console/limits-and-errors) | Fix a failed call. |
