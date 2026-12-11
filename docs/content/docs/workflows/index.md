---
title: Workflows
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Write a long job as durable steps in one function, start it from a route, and read its status later. Runs on Cloudflare, Vercel, Node, and Docker.
navigation.order: 1
icon: i-lucide-workflow
---

::product-hero{install="vitehub add workflow" headline="Write long jobs as durable steps." tagline="Define `run(event, step)` with `defineWorkflow()` and control runs with `useWorkflow()` from `vite-hub/workflow`."}
  :landing-demo{name="workflows"}
::

## Use it when

| You need | Use |
| --- | --- |
| Multi-step durable jobs, long sleeps, or event waits | Workflows |
| One independent background job | [Queue](/docs/queue) |
| Work that starts on a cron schedule | [Schedule](/docs/schedule) |

## Hosts

::support-matrix{rows="workflow"}
::

[Compare Workflow hosts](/docs/workflows/hosts).

## What you get

- [Saved steps](/docs/workflows/steps): `step.do()` stores each JSON result and retries failed steps with per-step limits and timeouts.
- [Sleeps and events](/docs/workflows/sleep-and-events): sleep for days or wait for `sendEvent()`. Timed-out waits return `null`.
- [Errors as values](/docs/workflows/server-api): methods such as `start()` return `[error, data]`; `defer()` returns nothing and logs failures. Payload validation requires a Workflow schema.
- [Host capabilities](/docs/workflows/hosts#capabilities): Cloudflare Workflows, Vercel Workflow DevKit, and OpenWorkflow share one API and expose `capabilities`.

## Limits

- Run IDs cap at 100 characters; `list()` and `start-batch` cap at 100 items.
- Cloudflare: 365-day max sleep or retry wait, 10-minute default step timeout, 100 items or 1 MiB per `startBatch()`, no `list()`.
- Vercel: no `concurrency`, `pause()`, `resume()`, or `restart()`; custom IDs reserve 30 days.
- OpenWorkflow: 10 runs per worker by default, 365-day max retry wait, no `pause()` or `resume()`.

See [Limits and errors](/docs/workflows/limits-and-errors).

## Next

- [Build your first Workflow](/docs/workflows/get-started)
- [Write durable steps](/docs/workflows/steps)
- [Read the server API](/docs/workflows/server-api)

::agent-only
Import `defineWorkflow`, `useWorkflow`, and `NonRetryableError` from `vite-hub/workflow`. Enable with `vitehub add workflow` (`workflow: true` in `vitehub()`).

Place Workflow Definitions in `server/workflows/<name>.ts` using `defineWorkflow({ async run(event, step) { ... } })`. Do not use the removed `handler` option or numbered step files. Put every side effect inside `step.do()` and keep code outside `step.do()` deterministic on replay.

`useWorkflow(name)` methods return `[error, data]`, except `defer()`, which returns nothing and logs failures. Without a Workflow `schema`, `start()` accepts the payload as-is. Key codes: `WORKFLOW_PAYLOAD_INVALID`, `WORKFLOW_RUN_ID_INVALID`, `WORKFLOW_OPERATION_UNSUPPORTED`, `WORKFLOW_RUN_NOT_FOUND`, `WORKFLOW_PROVIDER_OPERATION_FAILED`. Check `useWorkflow(name).capabilities` before calling `pause`, `resume`, `restart`, or `list`.

Prove start, a retry, a sleep or event, and the final result with `vitehub workflow runs get <id>`.
::
