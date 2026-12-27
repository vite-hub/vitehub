import { operationInputJsonSchema } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { allowedConsoleSections, consoleOperationGranted, readConsoleOperationUser } from "./access.ts"
import { consoleOperationRegistry } from "./operation-contributions.ts"
import { getConsoleBuild, getConsoleProjectName, getConsoleSections } from "./sections.ts"
import { consoleState } from "../../internal.ts"

import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { AnyOperation, OperationKind, OperationUser } from "@vite-hub/internal/operations"
import type { ConsoleOperationContext } from "./access.ts"
import type { ConsoleSectionsResponse } from "./sections.get.ts"

/** What the production build of the app recorded about its source. A development server has none. */
export interface ConsoleProjectBuild {
  /** When the build ran, as an ISO time. */
  time: string
  /** The host that the build targets, and the Nitro preset that ViteHub builds with for it. */
  host?: { name: ViteHubHost, preset: string }
  /** The framework that built the app, and its installed version. */
  framework?: { name: "nitro" | "nuxt", version?: string }
  /** The Git commit of the build, from CI variables or `git`. A build without Git has none. */
  commit?: {
    sha: string
    /** The first line of the commit message. */
    message?: string
    /** The name of the commit author, without the email. */
    author?: string
    login?: string
    branch?: string
    /** The github.com repository of the commit, as `owner/name`, so the Console can compare the commit with the default branch. */
    repository?: string
  }
}

/** One operation as the ViteHub MCP shows it to an Agent: what it does and the input it takes. */
export interface ConsoleOperationReference {
  name: string
  kind: OperationKind
  description: string
  /** The JSON Schema of the input. */
  input: Record<string, unknown>
}

/** The answer of `project.get`: what this project runs, and what this caller may use in it. */
export interface ConsoleProject {
  /** The version of this answer. A Console stops when the major version is one that it does not know. */
  protocol: 1
  /** The project name of the Console, from the app's `package.json` or its folder. */
  name?: string
  /** The `vite-hub` version that the app runs. */
  vitehub: string
  /** The production build that serves this answer. */
  build?: ConsoleProjectBuild
  /** The Comments of the app, when the caller may open the Comments section. */
  comments?: { open: number }
  /** The installed Console sections that the caller may open. */
  sections: string[]
  /** The limits the app understands for the visible sections. Each member still needs the app's own grant. */
  supportedSectionLimits?: string[]
  /** The installed operations that the caller may call. Each call checks its section again. */
  operations: string[]
  /**
   * Each operation of `operations` with its kind, description, and input, for the ViteHub MCP, so an Agent sends the
   * right fields on the first call. Other callers get it with the input `reference: true`, as the Console page does for
   * the tools of a browser Agent.
   */
  reference?: ConsoleOperationReference[]
  /**
   * What the Console page shows in its rail and Overview, the answer of `sections.list`, so the page opens the project
   * with one call. The CLI and the ViteHub MCP do not get it.
   */
  navigation?: ConsoleSectionsResponse
}

/**
 * Describe the project for one Console access. `console.authorize` limits the sections and the operations. With
 * `navigation`, the answer also has the sections that the Console page shows. With `reference`, it describes the
 * operations that an Agent may call, which the ViteHub MCP always gets.
 */
export async function readConsoleProject(ctx: Pick<ConsoleOperationContext, "app" | "caller">, options: { navigation?: boolean, reference?: boolean } = {}): Promise<ConsoleProject> {
  const { access } = ctx.app
  const installed = getConsoleSections()
  const sections = allowedConsoleSections(access, installed)
  const supportedSectionLimits = sections.flatMap(section => section === "content" ? ["content:read", "content:edit", "content"] : [`${section}:read`, section])
  const registry = consoleOperationRegistry()
  const callable = registry.operations
    .filter(operation => consoleOperationGranted(access, operation))
    .filter(operation => access.surface !== "mcp" || operation.exclude?.mcp === undefined)
  const operations = callable.map(operation => operation.name)
  const reference = access.surface === "mcp" || options.reference
    ? callable.filter(operation => operation.exclude?.mcp === undefined).map(operationReference)
    : undefined
  const name = getConsoleProjectName()
  const build = getConsoleBuild()
  const navigation = options.navigation ? await (await import("./sections.get.ts")).listConsoleSections(access) : undefined
  const comments = sections.includes("comments") && operations.includes("comments.list")
    ? await countOpenComments(registry, ctx)
    : undefined
  return { protocol: 1, ...(name ? { name } : {}), vitehub: consoleState().vitehub ?? "0.0.0", ...(build ? { build } : {}), ...(comments ? { comments } : {}), sections, supportedSectionLimits, operations, ...(reference ? { reference } : {}), ...(navigation ? { navigation } : {}) }
}

async function countOpenComments(registry: ReturnType<typeof consoleOperationRegistry>, ctx: Pick<ConsoleOperationContext, "app" | "caller">): Promise<{ open: number } | undefined> {
  // SAFETY: A Console user from the Auth adapter has the id that the operation user needs.
  const user = ctx.app.user ?? await readConsoleOperationUser(ctx.app.access) as OperationUser | undefined ?? null
  const result = await registry.call("comments.list", { limit: 500 }, { ...ctx, app: { ...ctx.app, user } })
  if (!result.ok) return undefined
  const threads = v.safeParse(v.array(v.object({ status: v.string() })), result.output)
  if (threads.success) return { open: threads.output.filter(thread => thread.status === "open").length }
}

function operationReference(operation: AnyOperation): ConsoleOperationReference {
  const { $schema: _schema, ...input } = operationInputJsonSchema(operation)
  return { name: operation.name, kind: operation.kind, description: operation.description, input }
}
