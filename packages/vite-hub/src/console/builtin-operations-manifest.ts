import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import type { AnyOperation, OperationKind } from "@vite-hub/internal/operations"

/** Static metadata of every built-in Console operation for build-time uniqueness checks without loading their runtime trees. */
export interface BuiltinConsoleOperationManifestEntry {
  readonly cliCommand?: readonly string[]
  readonly excludeCli?: true
  readonly kind: OperationKind
  readonly name: string
  readonly section: string | false | null
}

/** Static manifest of every built-in Console operation owned by `vite-hub`. Verified by parity test against `loadConsoleOperations()`. */
export const builtinConsoleOperationManifest: readonly BuiltinConsoleOperationManifestEntry[] = [
  { name: "definitions.list", kind: "read", section: null, excludeCli: true },
  { name: "project.get", kind: "read", section: false },
  { name: "sections.list", kind: "read", section: false },
  { name: "agents.invoke", kind: "write", section: "agents", cliCommand: ["agent", "invoke"] },
  { name: "agents.list", kind: "read", section: "agents", cliCommand: ["agent", "list"] },
  { name: "channels.replay", kind: "write", section: "agents" },
  { name: "invocations.cancel", kind: "write", section: "agents", excludeCli: true },
  { name: "invocations.capabilities", kind: "read", section: "agents", excludeCli: true },
  { name: "invocations.delete", kind: "destructive", section: "agents", excludeCli: true },
  { name: "invocations.get", kind: "read", section: "agents", excludeCli: true },
  { name: "invocations.list", kind: "read", section: "agents", excludeCli: true },
  { name: "invocations.undo", kind: "write", section: "agents", excludeCli: true },
  { name: "invocations.usage", kind: "read", section: "usage", cliCommand: ["agent", "usage"] },
  { name: "invocations.workspace", kind: "read", section: "agents", excludeCli: true },
  { name: "search.query", kind: "read", section: "agents" },
  { name: "skills.inspect", kind: "read", section: "skills" },
  { name: "skills.select", kind: "write", section: "skills" },
  { name: "status.get", kind: "read", section: "agents", excludeCli: true },
  { name: "traces.get", kind: "read", section: "agents", excludeCli: true },
  { name: "traces.import", kind: "write", section: "agents", excludeCli: true },
  { name: "traces.list", kind: "read", section: "agents", excludeCli: true },
  { name: "traces.spans", kind: "read", section: "agents", excludeCli: true },
  { name: "auth.describe", kind: "read", section: "auth" },
  { name: "auth.overview", kind: "read", section: "auth" },
  { name: "auth.activity", kind: "read", section: "auth" },
  { name: "auth.users", kind: "read", section: "auth" },
  { name: "auth.user", kind: "read", section: "auth" },
  { name: "auth.sessions", kind: "read", section: "auth" },
  { name: "auth.organizations", kind: "read", section: "auth" },
  { name: "auth.organization", kind: "read", section: "auth" },
  { name: "auth.agents", kind: "read", section: "auth" },
  { name: "auth.ban", kind: "write", section: "auth" },
  { name: "auth.unban", kind: "write", section: "auth" },
  { name: "auth.remove", kind: "destructive", section: "auth" },
  { name: "auth.revoke-sessions", kind: "destructive", section: "auth" },
  { name: "auth.set-role", kind: "write", section: "auth" },
  { name: "auth.edit-field", kind: "write", section: "auth" },
  { name: "auth.revoke-session", kind: "destructive", section: "auth" },
  { name: "auth.revoke-consent", kind: "destructive", section: "auth" },
  { name: "auth.set-sign-up-mode", kind: "write", section: "auth" },
  { name: "auth.impersonate", kind: "write", section: "auth" },
  { name: "auth.stop-impersonating", kind: "write", section: "auth" },
  { name: "databases.browse", kind: "read", section: "databases", cliCommand: ["database", "rows"] },
  { name: "databases.migrations", kind: "read", section: "databases", cliCommand: ["database", "migrations"] },
  { name: "databases.tables", kind: "read", section: "databases", cliCommand: ["database", "tables"] },
  { name: "events.deliveries", kind: "read", section: "databases" },
  { name: "events.replay", kind: "destructive", section: "databases" },
  { name: "events.retry", kind: "write", section: "databases" },
  { name: "documents.action", kind: "write", section: null },
  { name: "documents.preview", kind: "read", section: null },
  { name: "env.get", kind: "read", section: "env" },
  { name: "logs.list", kind: "read", section: "logs" },
  { name: "media.action", kind: "write", section: null },
  { name: "media.crop", kind: "write", section: null },
  { name: "media.upload", kind: "write", section: null },
  { name: "site.access", kind: "read", section: "site", excludeCli: true },
  { name: "workspaces.files", kind: "read", section: "workspaces" },
]

const emptyInput = v.object({})
const dynamicSection = () => undefined
const noopRun = () => undefined
const stubText = () => "ok"

let cachedStubs: readonly AnyOperation[] | undefined

export function builtinConsoleOperationStubs(): readonly AnyOperation[] {
  return cachedStubs ??= builtinConsoleOperationManifest.map(entry => defineOperation({
    ...(entry.cliCommand ? { cli: { command: [...entry.cliCommand] } } : {}),
    ...(entry.kind === "destructive" ? { confirm: stubText } : {}),
    description: entry.name,
    exclude: {
      ...(entry.excludeCli ? { cli: "Built-in Console operation." } : {}),
      mcp: "Built-in Console operation.",
    },
    input: emptyInput,
    kind: entry.kind,
    name: entry.name,
    ...(entry.kind !== "read" ? { report: stubText } : {}),
    run: noopRun,
    section: entry.section === null ? dynamicSection : entry.section,
    user: false,
  }))
}
