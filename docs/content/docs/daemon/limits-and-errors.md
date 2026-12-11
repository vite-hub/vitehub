---
title: Daemon limits and errors
description: Fixed limits for Daemon state size, shutdown timeouts, leases, and host support, plus every DAEMON error code and fix.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

Check Daemon limits, shutdown timing, host restrictions, and `DAEMON_*` error codes before deploying.

## Limits

| Limit | Value | Notes |
| --- | --- | --- |
| Daemon `state` size | 65,536 bytes of JSON | Larger payloads fail with `DAEMON_STATE_TOO_LARGE`. Keep large data in Database, KV, or Blob. |
| Default `shutdownTimeout` | `25s` | The server drain waits for the longest `shutdownTimeout` plus 5 seconds. Raise Docker `stop_grace_period` above that total. |
| `instances` option | Literal `0` or `1` | Static literal read at build time. `0` disables the Daemon. |
| Multi-server failover (Node) | About 30 seconds | Uses Lease `daemon:<name>` in `vitehub_leases` and records in `vitehub_daemons`. |
| Remote restart pickup (Node) | Within 10 seconds | The active holder checks `restartRequestedAt` on its heartbeat. |
| Cloudflare Durable Object alarm | Every 30 seconds | Deploys and evictions stop the object without calling `onStop()`. Persist cursors continuously. |
| Vercel Daemon runtime | Node.js 24 (`engines.node: "24.x"`) | Requires a shared Postgres or remote libSQL Database and committed `vercel.json` / `Dockerfile.vitehub` from `vitehub prepare`. |
| Netlify and Deno | Unsupported | Builds fail with `DAEMON_HOST_UNSUPPORTED`. |

## Runtime rules

- Keep `run()` pending until `signal` aborts. Returning early logs `DAEMON_RUN_ENDED` and restarts `run()` with backoff.
- Call `state.set()` only while `run()` is active or inside `onStop()`. Writes after shutdown or Lease loss fail with `DAEMON_STATE_CLOSED`.
- `state.set(value, { transaction })` works only when Daemon state lives in the Default Database (Postgres or libSQL); otherwise it fails with `DAEMON_STATE_TRANSACTION_UNSUPPORTED`.
- Make Daemon work idempotent: a new holder can start before a demoted holder finishes `onStop()`.

## Errors

Runtime operations return `[error, data]` or record structured diagnostics with `code`, `why`, `fix`, and `docs`. Build and Definition validation errors throw.

| Code | When |
| --- | --- |
| `DAEMON_DEFINITION_INVALID` | Invalid `defineDaemon()` export or option shape (`run`, `shutdownTimeout`, `memory`, `instances`, `disabled`). |
| `DAEMON_HOST_UNSUPPORTED` | Building Daemons for Netlify or Deno. |
| `DAEMON_NOT_FOUND` | Requesting or restarting a Daemon name that is not registered. |
| `DAEMON_RUN_ENDED` | `run()` returned before `signal` aborted. |
| `DAEMON_STATE_CLOSED` | `state.set()` ran after stop or Lease loss. |
| `DAEMON_STATE_INVALID` | Non-JSON value passed to `state.set()`. |
| `DAEMON_STATE_TOO_LARGE` | Serialized state exceeds 65,536 bytes. |
| `DAEMON_STATE_TRANSACTION_UNSUPPORTED` | `state.set()` passed `transaction` without a Database-backed Daemon store. |
| `DAEMON_STORE_FAILED`, `DAEMON_DATABASE_RESULT_INVALID` | Failed reading or writing Daemon state in the Database or `.vitehub/data/daemons/`. |
| `DAEMON_VERCEL_CONFIG_STALE`, `DAEMON_VERCEL_DATABASE_REQUIRED`, `DAEMON_VERCEL_RUNTIME_UNSUPPORTED` | Missing or stale Vercel Daemon build files, missing shared Database, or unsupported Node/Bun runtime on Vercel. |

See [Daemon diagnostics](/docs/daemon/diagnostics) for every code and fix, and [Daemon hosts](/docs/daemon/hosts) for per-host setup.
