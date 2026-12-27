---
title: Performance
description: The dev-start time that ViteHub targets, how we measure it, and the CI check that keeps it.
navigation.order: 35.5
navigation.group: Deploy and operate
icon: i-lucide-gauge
---

ViteHub adds work to the Vite dev server: it discovers Definitions, writes generated files, and starts its integrations. This page states how much time that may take, and how we check it.

## Today

A 10-Definition app gives its first response in about 3.9 s on the CI runner.

| Definitions | First response, median | Rediscovery, median |
| --- | --- | --- |
| 10 | 3,924 ms | 10.5 ms |
| 100 | 4,079 ms | 14.1 ms |

- **First response** is the time from the start of the dev server process until `/api/bench-health` returns 200. It includes the Node start, the Vite import, the load of `vite.config.ts` with the ViteHub plugins, Definition discovery, and the server listen, which took about 1.6 s. The rest, about 2.3 s, is the first request: the server environment loads and runs the route.
- **Rediscovery** is the time from a change to the Rate Limit ID in one route until the hot update hooks finish in all Vite environments.

Each value is the median of 5 runs after 1 warmup run. The spread between runs was about 1 percent.

## Target

The CI check divides each child's first-response time by that same child's listen time, then compares the median of those ratios with the budget. This reduces sensitivity to runner speed. For a listen time below 1,000 ms, the check adds the difference to both times before division. This keeps the first request allowance at 1,800 ms when startup gets faster. The separate time limits use the raw measurements.

In a historical replay of 65 CI jobs, median listen times ranged from about 1.0 s to 1.9 s.

| Definitions | Ratio limit | Listen ceiling | First response ceiling | Rediscovery ceiling |
| --- | --- | --- | --- | --- |
| 10 | 2.8 | 2,100 ms | 6,000 ms | 25 ms |
| 100 | 2.8 | 2,100 ms | 6,000 ms | 30 ms |

The 2.8 limit comes from the historical replay, which divided the response median by the listen median. With listen unchanged, a simulated 15 percent response slowdown exceeded that limit in 29 of 65 jobs at 10 Definitions and 22 of 65 at 100; a 20 percent slowdown exceeded it in all 65 at both sizes. Those rates describe the original replay, not the paired calculation.

A slowdown before listen can make the ratio smaller even as startup gets slower. The separate listen ceiling catches large pre-listen regressions and is about 10 percent above the highest historical listen median (1,901 ms). The millisecond ceilings apply to the median of each timing and can still miss smaller regressions.

## Goal

Our goal is a first response in 50 ms for a 10-Definition app, as in Daniel Roe's talk on fast dev servers. Today it is about 3.9 s, so the goal is not the gate.

## App

The bench generates one app for each size. The Definitions are spread over Agents, Workflows, Schedules, Queues, Rate Limits, and Workspaces. The app uses `vitehub({ host: "node", kv: true, rateLimit: true, agent: { models: { emulate: false } } })` and has one extra route, `server/api/bench-health.get.ts`. The Agents use local drivers and make no model calls. Turning off model emulation keeps startup work the same with or without an AI Gateway key.

## Machine

The numbers come from the GitHub Actions `ubuntu-latest` runner on 5 December 2026: an AMD EPYC 9V74 with 4 cores, 16 GB of memory, and Node 24.23.0.

A local machine gives other numbers. On a shared machine they can change by seconds between runs, so compare a local run only with another local run.

## Command

Build `vite-hub` first, then run the bench from the repository root:

```bash [Terminal]
vp run -t vite-hub#build
vp run bench dev-start --sizes 10,100 --runs 5 --warmup 1 --budget scripts/bench/dev-start.budget.json
```

The benchmark disables the Node.js compile cache in each child process. Reusing compiled modules across runs can shorten the listen time disproportionately and raise the response/listen ratio even when the first response gets faster.

The command prints a table with the value and the limit of each size, along with the listen and response medians for context. It exits with code 1 when a value is above its limit, or when a size has no limit. A failure looks like this:

```text [Terminal]
Definitions  metric           value       limit  result          raw times
         10  response/listen   2.91         2.8  over by 0.11    response 4900 ms, listen 1684 ms (medians)
```

## CI check

The `dev-start budget` job takes 20 timed samples per size after one warmup. Each size runs first 10 times and second 10 times. The median includes every timed sample. The job runs on a pull request when `node test/run-package-task.mjs test --affected <base> --packages vite-hub --list` selects `vite-hub`. That is the selector of the package tests. It selects `vite-hub` when the pull request changes `vite-hub` or a workspace package that it depends on, such as `@vite-hub/rate-limit` or `@vite-hub/workspace`, or a shared file such as `pnpm-lock.yaml` or `scripts/bench`. It also selects `vite-hub` for `docs/content`, which the `vite-hub` tests read. It does not run on a push to `main`.
