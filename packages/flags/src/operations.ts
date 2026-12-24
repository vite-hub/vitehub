import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { Result } from "@vite-hub/runtime"
import type { FlagSummary } from "./runtime.ts"
import type { FlagExplanation, FlagRule, FlagUser } from "./types.ts"

const runtime = () => import("./runtime.ts")

async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const [error, value] = await result
  if (error) throw error
  return value
}

function defineFlagsOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "flags", user: false })
}

function text(value: unknown): string {
  return value === null || value === undefined ? "-" : typeof value === "string" ? value : JSON.stringify(value)
}

function formatList(rows: FlagSummary[]): string {
  if (!rows.length) return "No flags. Add server/flags.ts with defineFlags().\n"
  return `${table([
    ["FLAG", "DEFAULT", "RULE", "PUBLIC", "USER CHOICE", "DESCRIPTION"],
    ...rows.map(row => [row.stale ? `${row.name} (not in code)` : row.name, text(row.default), text(row.rule), row.public ? "yes" : "no", row.userChoice ? "yes" : "no", row.description ?? "-"]),
  ])}\n`
}

type ExplainRow = FlagExplanation & { user: FlagUser | null }

function formatExplain(row: ExplainRow): string {
  const why = { everyone: "the stored rule for everyone", choice: "the user's own choice", users: "the stored rule, which names the user", roles: "the stored rule, which names a role of the user", percent: "the stored rule, which includes the user in its percent", default: "the default in code" }[row.source]
  const role = row.user && !row.user.role ? "Role: not given, so a rule or default that reads a role sees none. Pass --role to check it.\n" : ""
  return `${row.flag} is ${JSON.stringify(row.value)} from ${why}.\nRule: ${text(row.rule)}\nChoice: ${text(row.choice)}\n${role}`
}

const list = defineFlagsOperation<Record<string, never>, FlagSummary[]>({
  cli: { default: true, format: formatList },
  description: "List the flags of the code with their stored rules, and the stored rules of flags that the code no longer defines.",
  input: v.object({}),
  kind: "read",
  mcp: { catalog: true },
  name: "flags.list",
  run: async () => await unwrap((await runtime()).listFlags()),
})

const set = defineFlagsOperation<{ flag: string, value: boolean | string, users?: string[], roles?: string[], percent?: number }, { flag: string, rule: FlagRule }>({
  cli: { format: row => `Set ${row.flag} to ${JSON.stringify(row.rule)}.\n`, positional: ["flag", "value"] },
  description: "Store the rule of a flag, with no deploy. Without users, roles, or percent, the rule applies to everyone and wins over a user's own choice: use it as a kill switch.",
  input: v.object({
    flag: v.pipe(v.string(), v.minLength(1), v.description("The flag name, such as newEditor.")),
    value: v.pipe(v.union([v.boolean(), v.string()]), v.description("true, false, or one of the flag's values.")),
    users: v.optional(v.pipe(v.array(v.string()), v.description("User ids that get the value."))),
    roles: v.optional(v.pipe(v.array(v.string()), v.description("Roles that get the value, such as admin."))),
    percent: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(100), v.description("A share of signed-in users, 0 to 100."))),
  }),
  kind: "write",
  mcp: { catalog: true },
  name: "flags.set",
  run: async ({ flag, value, ...conditions }) => await unwrap((await runtime()).setFlagRule(flag, { value, ...conditions })),
  report: row => `Set ${row.flag} to ${JSON.stringify(row.rule)}.`,
})

const clear = defineFlagsOperation<{ flag: string }, { flag: string, cleared: boolean }>({
  cli: { format: row => row.cleared ? `Cleared the rule of ${row.flag}.\n` : `${row.flag} has no stored rule.\n`, positional: ["flag"] },
  description: "Remove the stored rule of a flag, so the users' own choices and the default in code apply again.",
  input: v.object({ flag: v.pipe(v.string(), v.minLength(1)) }),
  kind: "write",
  mcp: { catalog: true },
  name: "flags.clear",
  run: async input => await unwrap((await runtime()).clearFlagRule(input.flag)),
  report: row => row.cleared ? `Cleared the rule of ${row.flag}.` : `${row.flag} has no stored rule.`,
})

const explain = defineFlagsOperation<{ flag: string, user?: string, role?: string }, ExplainRow>({
  cli: { format: formatExplain, positional: ["flag", "user"] },
  description: "Show the value of a flag for one user and where it comes from. Without a user, it shows the value for a visitor who is not signed in.",
  input: v.object({
    flag: v.pipe(v.string(), v.minLength(1)),
    user: v.optional(v.pipe(v.string(), v.minLength(1), v.description("The user id."))),
    role: v.optional(v.pipe(v.string(), v.description("The role of the user, such as admin."))),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "flags.explain",
  run: async (input) => {
    const user = input.user ? { id: input.user, role: input.role ?? null } : null
    return { ...await unwrap((await runtime()).explainFlag(input.flag, user)), user }
  },
})

/** The `flags.*` operations: list, set, clear, and explain. The Console, `vitehub flags`, and MCP run them. */
export const flagsOperations: readonly AnyOperation[] = [list, set, clear, explain]

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"
