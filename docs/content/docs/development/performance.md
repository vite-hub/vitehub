---
title: Performance
description: The dev-start time that ViteHub targets, how we measure it, and the CI check that keeps it.
navigation.order: 35.5
navigation.group: Proof and recovery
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

The CI check compares the first response with the listen time of the same run, because a CI runner can be 1.8 times slower than another one. The listen time was between 1.0 s and 1.9 s on 65 runs of 10 and 100 Definitions, and a fixed limit in ms failed about 1 run in 8 on a slow runner. The first response was 2.34 to 2.64 times the listen time on every runner.

| Definitions | Ratio, 65 CI runs: median, highest | Ratio limit | First response ceiling | Rediscovery ceiling |
| --- | --- | --- | --- | --- |
| 10 | 2.43, 2.60 | 2.8 | 6,000 ms | 25 ms |
| 100 | 2.43, 2.64 | 2.8 | 6,000 ms | 30 ms |

The ratio limit is 6 percent above the highest ratio that we saw and 15 percent above the median. A change that makes the response 15 percent slower while the listen time stays the same fails, and so does a 20 percent change, even on the fastest runner. The ceilings are 30 percent above the slowest median that we saw, so noise cannot reach them.

The ratio cannot see a change that slows the listen phase and the first request by the same share. Only the ceiling catches a large change like that.

## Goal

Our goal is a first response in 50 ms for a 10-Definition app, as in Daniel Roe's talk on fast dev servers. Today it is about 3.9 s, so the goal is not the gate.

## App

The bench generates one app for each size. The Definitions are spread over Agents, Workflows, Schedules, Queues, Rate Limits, and Workspaces. The app uses `vitehub({ host: "node", kv: true, rateLimit: true })` and has one extra route, `server/api/bench-health.get.ts`.

## Machine

The numbers come from the GitHub Actions `ubuntu-latest` runner on 5 December 2026: an AMD EPYC 9V74 with 4 cores, 16 GB of memory, and Node 24.23.0.

A local machine gives other numbers. On a shared machine they can change by seconds between runs, so compare a local run only with another local run.

## Command

Build `vite-hub` first, then run the bench from the repository root:

```bash [Terminal]
vp run -t vite-hub#build
vp run bench dev-start --sizes 10,100 --runs 5 --warmup 1 --budget scripts/bench/dev-start.budget.json
```

The command prints a table with the value and the limit of each size, and the raw listen and response times. It exits with code 1 when a value is above its limit, or when a size has no limit. A failure looks like this:

```text [Terminal]
Definitions  metric           value       limit  result          raw times
         10  response/listen   2.91         2.8  over by 0.11    response 4900 ms, listen 1684 ms
```

## CI check

The `dev-start budget` job runs this command on a pull request when `node test/run-package-task.mjs test --affected <base> --packages vite-hub --list` selects `vite-hub`. That is the selector of the package tests. It selects `vite-hub` when the pull request changes `vite-hub` or a workspace package that it depends on, such as `@vite-hub/rate-limit` or `@vite-hub/workspace`, or a shared file such as `pnpm-lock.yaml` or `scripts/bench`. It also selects `vite-hub` for `docs/content`, which the `vite-hub` tests read. It does not run on a push to `main`.
