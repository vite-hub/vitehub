import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { consoleTeamHeaders, selectConsole } from "./console-auth.ts"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { ConsoleApp } from "@vite-hub/internal/console-operations"

export type { ConsoleApp }

/**
 * A Console that the CLI calls with the API key of `vitehub login` or `VITEHUB_CONSOLE_TOKEN`. A route that is not an
 * account operation acts on the team of `--team` or `VITEHUB_CONSOLE_TEAM`, else the default team of the key. An operation
 * names its team in its `team` input.
 */
export interface ConsoleClient {
  origin: string
  /** Throws a diagnostic for a refusal. Its `changed` is `"unknown"` when the Console may have done the work. */
  request: (path: string, init?: { body?: unknown, method?: string }) => Promise<{ status: number, body: Record<string, unknown> }>
}

/**
 * The Console of `--console`, else `VITEHUB_CONSOLE_URL`, else `console.url` in the app config, else the only saved
 * Console, else console.vitehub.dev.
 */
export async function openConsole(context: Pick<ViteHubCliContext, "cwd" | "env" | "fetch">, console?: string): Promise<ConsoleClient> {
  const { origin, credential } = await selectConsole(context, console)
  if (!credential) throw cliErrorDiagnostics.CLI_CONSOLE_SIGNED_OUT({ console: origin })
  return consoleClient(context, credential)
}

const operationsPath = "/api/operations/"

export function consoleClient(context: Pick<ViteHubCliContext, "fetch"> & Partial<Pick<ViteHubCliContext, "env">>, credential: { origin: string, token: string }, signal?: AbortSignal): ConsoleClient {
  return {
    origin: credential.origin,
    async request(path, init = {}) {
      const response = await (context.fetch ?? fetch)(`${credential.origin}${path}`, {
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        headers: { accept: "application/json", authorization: `Bearer ${credential.token}`, ...(path.startsWith(operationsPath) ? {} : consoleTeamHeaders(context.env ?? {})), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
        method: init.method ?? "GET",
        ...(signal ? { redirect: "error", signal } : {}),
      }).catch((error: unknown) => {
        throw Object.assign(cliErrorDiagnostics.CLI_CONSOLE_REQUEST_FAILED({ code: "FETCH_FAILED", console: credential.origin, message: `The Console did not answer ${path}: ${error instanceof Error ? error.message : String(error)}` }), { changed: "unknown" })
      })
      if (response.status === 401) throw cliErrorDiagnostics.CLI_CONSOLE_SIGNED_OUT({ console: credential.origin })
      const body: unknown = response.status === 204 ? {} : await response.json().catch(() => ({}))
      const record = body instanceof Object ? body as Record<string, unknown> : {}
      if (response.status === 404 && path.startsWith(operationsPath) && record.ok !== false) {
        throw cliErrorDiagnostics.CLI_CONSOLE_OUTDATED({ console: credential.origin, name: path.slice(operationsPath.length) })
      }
      if (!response.ok) {
        const failure = record.failure instanceof Object ? record.failure : record
        const code: unknown = Reflect.get(failure, "code")
        const fix: unknown = Reflect.get(failure, "fix")
        const message: unknown = Reflect.get(failure, "why") ?? Reflect.get(failure, "message")
        throw Object.assign(cliErrorDiagnostics.CLI_CONSOLE_REQUEST_FAILED({
          code: typeof code === "string" ? code : String(response.status),
          console: credential.origin,
          ...(typeof fix === "string" ? { fix } : {}),
          message: typeof message === "string" ? message : `${credential.origin} answered ${response.status} to ${path}.`,
        }), { changed: record.changed ?? (response.status < 500 ? "no" : "unknown") })
      }
      return { body: record, status: response.status }
    },
  }
}

/** The apps of the team of the key. */
export async function listConsoleApps(client: ConsoleClient): Promise<ConsoleApp[]> {
  const { body } = await client.request("/api/projects")
  // SAFETY: `GET /api/projects` answers `{ projects }` with the project rows of the team.
  return Array.isArray(body.projects) ? body.projects as ConsoleApp[] : []
}

/** Link an app, or register a site with `kind: "site"`. Linking a URL again returns the same link with `created: false`. */
export async function linkConsoleApp(client: ConsoleClient, input: { url: string, label?: string, kind?: "site" }): Promise<{ app: ConsoleApp, created: boolean }> {
  const { body, status } = await client.request("/api/projects", { body: input, method: "POST" })
  // SAFETY: A `200` or `201` of `POST /api/projects` has `{ project }`.
  return { app: body.project as ConsoleApp, created: status === 201 }
}

/** What `project.get` of the app answers to a signed request of the Console. `linked` is true when the app knows the key. */
export interface ConsoleAppCheck {
  answer: unknown
  linked: boolean
  status: number
}

export async function checkConsoleApp(client: ConsoleClient, id: string): Promise<ConsoleAppCheck> {
  const { body } = await client.request(`/api/projects/${encodeURIComponent(id)}/check`, { body: {}, method: "POST" })
  return { answer: body.answer, linked: body.linked === true, status: typeof body.status === "number" ? body.status : 0 }
}

/** The Console page of an app. */
export function consoleAppUrl(origin: string, app: Pick<ConsoleApp, "url">): string {
  return `${origin}/open?project=${encodeURIComponent(app.url)}`
}

/** The text of a check that did not link, such as `401 CONSOLE_KEY_UNKNOWN: ...`. */
export function checkProblem(check: ConsoleAppCheck): string {
  const answer = Object(check.answer)
  const code: unknown = Reflect.get(answer, "code")
  const message: unknown = Reflect.get(answer, "message")
  return [check.status ? String(check.status) : "", typeof code === "string" ? code : ""].filter(Boolean).join(" ") + (typeof message === "string" ? `: ${message}` : "")
}
