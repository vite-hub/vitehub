---
title: Performance
description: The dev-start time that ViteHub targets, how we measure it, and the CI check that keeps it.
navigation.order: 35.5
navigation.group: Proof and recovery
icon: i-lucide-gauge
---

ViteHub adds work to the Vite dev server: it discovers Definitions, writes generated files, and starts its integrations. This page states how much time that may take, and how we check it.

## Target

| Definitions | First response | Rediscovery after one change |
| --- | --- | --- |
| 10 | 15,000 ms or less | 1,000 ms or less |
| 100 | 15,000 ms or less | 2,000 ms or less |

The values are the median of 5 runs. They are in `scripts/bench/dev-start.budget.json`.

- **First response** is the time from the start of the process until `/api/bench-health` returns 200.
- **Rediscovery** is the time from a change to the Rate Limit ID in one route until the hot update hooks finish in all Vite environments.

This first budget is generous on purpose. It comes from a local run on a shared machine, not from the CI runner. We will set it to the CI median plus 25 percent after the check has run in CI.

## Goal

Our goal is a first response in 50 ms for a 10-Definition app, as in Daniel Roe's talk on fast dev servers. The code does not meet it yet, so it is a goal and not the gate.

## App

The bench generates one app for each size. The Definitions are spread over Agents, Workflows, Schedules, Queues, Rate Limits, and Workspaces. The app uses `vitehub({ host: "node", kv: true, rateLimit: true })` and has one extra route, `server/api/bench-health.get.ts`.

## Machine

The gate runs on the GitHub Actions `ubuntu-latest` runner.

The first local measure ran on 5 December 2026 on an AMD Ryzen 7 255 with 16 cores, 29 GB of memory, Linux 7.0, and Node 24.21.0. Other jobs used the machine at the same time, with a load average of 42 to 64.

| Definitions | First response, median (min) | Rediscovery, median (min) |
| --- | --- | --- |
| 10 | 9,573 ms (4,154 ms) | 22 ms (17 ms) |
| 100 | 5,214 ms (4,370 ms) | 451 ms (11 ms) |

## Command

Build `vite-hub` first, then run the bench from the repository root:

```bash [Terminal]
vp run -t vite-hub#build
vp run bench dev-start --sizes 10,100 --runs 5 --warmup 1 --budget scripts/bench/dev-start.budget.json
```

The command prints a table with the median and the budget of each size. It exits with code 1 when a median is above its budget.

## CI check

The `dev-start budget` job runs this command on each pull request that changes `packages/vite-hub`, `packages/internal`, or `scripts/bench`. It does not run on other pull requests or on a push to `main`.
