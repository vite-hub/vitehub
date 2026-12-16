import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { DaemonInfo } from "./runtime.ts"

const runtime = () => import("./runtime.ts")

const name = v.pipe(v.string(), v.minLength(1))

/** What `daemon.list` returns. */
export interface DaemonListResult {
  daemons: Omit<DaemonInfo, "state">[]
}

/** What `daemon.restart` returns. `now` when the server that answered holds the Daemon, else `requested`. */
export interface DaemonRestartResult {
  name: string
  restart: "now" | "requested"
}

function formatList({ daemons }: DaemonListResult): string {
  if (daemons.length === 0) return "No Daemons.\n"
  return `${table([
    ["DAEMON", "STATUS", "HOLDER", "HEARTBEAT", "RESTARTS", "LAST ERROR"],
    ...daemons.map(daemon => [daemon.name, daemon.disabled !== undefined ? "off" : daemon.status, daemon.holder ?? "-", daemon.heartbeatAt ?? "-", String(daemon.restarts), daemon.lastError?.message ?? "-"]),
  ])}\n`
}

function formatDaemon(daemon: DaemonInfo): string {
  const status = daemon.disabled === undefined ? daemon.status : daemon.disabled ? `off: ${daemon.disabled}` : "off"
  return `${table([
    ["Daemon", daemon.name],
    ["Status", status],
    ["Holder", daemon.holder ?? "-"],
    ["Started at", daemon.startedAt ?? "-"],
    ["Heartbeat at", daemon.heartbeatAt ?? "-"],
    ["Restarts", String(daemon.restarts)],
    ["Last error", daemon.lastError ? `${daemon.lastError.message} (${daemon.lastError.at})` : "-"],
    ["Shutdown timeout", daemon.shutdownTimeout],
    ["This server", `${daemon.server.id} (${daemon.server.role})`],
  ])}\nState: ${daemon.state === undefined ? "-" : JSON.stringify(daemon.state)}\n`
}

function formatRestart({ name, restart }: DaemonRestartResult): string {
  return restart === "now" ? `Restarted ${name}.\n` : `Asked the holder of ${name} to restart it at its next heartbeat, within 10 s.\n`
}

function defineDaemonOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "daemons", user: false })
}

const list = defineDaemonOperation<Record<string, never>, DaemonListResult>({
  cli: { command: ["daemons", "list"], format: formatList },
  description: "List the Daemons with their status, holder, last heartbeat, restarts, and last error.",
  input: v.object({}),
  kind: "read",
  mcp: { catalog: true },
  name: "daemon.list",
  run: async () => ({ daemons: await (await runtime()).listDaemons() }),
})

const get = defineDaemonOperation<{ name: string }, DaemonInfo>({
  cli: { command: ["daemons", "get"], format: formatDaemon, positional: ["name"] },
  description: "Show one Daemon with its stored state. `status` is `running`, `restarting`, or `stopped`. `server.role` tells if the server that answered holds it (`holder`), waits to take over (`standby`), or has `DAEMONS=false` or a `disabled()` reason (`off`). `disabled` tells why this server keeps the Daemon off.",
  input: v.object({ name }),
  kind: "read",
  mcp: { catalog: true },
  name: "daemon.get",
  run: async input => await (await runtime()).getDaemon(input.name),
})

const restart = defineDaemonOperation<{ name: string }, DaemonRestartResult>({
  cli: { command: ["daemons", "restart"], format: formatRestart, positional: ["name"] },
  description: "Stop a Daemon and start it again. Its signal aborts and its onStop callbacks run. When another server holds it, the holder restarts it at its next heartbeat.",
  input: v.object({ name }),
  kind: "write",
  mcp: { catalog: true },
  name: "daemon.restart",
  run: async input => await (await runtime()).restartDaemon(input.name),
  report: output => output.restart === "now" ? `Restarted ${output.name}.` : `Asked the holder of ${output.name} to restart it.`,
})

/** The `daemon.*` operations: list, get, and restart. `vitehub daemon` and agents run them. */
export const daemonOperations: readonly AnyOperation[] = [list, get, restart]
