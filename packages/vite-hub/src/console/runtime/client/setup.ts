/** The dev Setup endpoints of the Vite dev server, as the Setup section calls them. */

import * as v from "valibot"

import { resolveProjectUrl } from "./project"
import { ConsoleRequestError } from "./request"

export type SetupLevel = "native" | "explicit" | "unsupported" | "unknown"

export interface SetupSupport {
  level: SetupLevel
  detail: string
  display?: string
  guarantee?: string
  option?: string
}

export interface SetupFeatureState {
  id: string
  enabled: "on" | "off" | "unknown"
  reason: "config" | "default" | "implied"
  support: SetupSupport
  missingPackages: readonly string[]
  fix?: string
}

export interface SetupStatusDocument {
  root: string
  framework: "vite" | "nuxt" | "none"
  config: { file?: string, form?: string, manual?: string }
  host: { name: string, source: "config" | "env" | "default" }
  packageManager: string
  features: readonly SetupFeatureState[]
}

export interface SetupCatalogFeature {
  id: string
  title: string
  summary: string
  docs: string
  hosts: Readonly<Record<string, SetupSupport>>
  definition?: { dir: string }
}

export interface SetupCatalogDocument {
  hosts: readonly string[]
  features: readonly SetupCatalogFeature[]
}

export interface SetupChange {
  path: string
  kind: "create" | "patch" | "delete"
  before?: string
  after: string
  diff: string
}

export interface SetupError {
  code: string
  message: string
  why: string
  fix?: string
  docs?: string
}

export interface SetupMissing {
  field: string
  choices?: readonly (string | { id: string, name?: string })[]
}

/** A plan or applied document of `vitehub add` or `vitehub remove`, or the error document of a failed command. */
export interface SetupPlanDocument {
  status?: "planned" | "applied" | "unchanged"
  features?: readonly string[]
  changes?: readonly SetupChange[]
  install?: { packages: readonly string[], devPackages: readonly string[], command?: string }
  uninstall?: { packages: readonly string[], devPackages: readonly string[], command?: string }
  implied?: readonly string[]
  turnedOff?: readonly string[]
  nextSteps?: readonly string[]
  planId?: string
  command?: string
  restart?: boolean
  restartRequired?: boolean
  error?: SetupError
  missing?: readonly SetupMissing[]
  rerun?: string
}

export interface SetupPlanRequest {
  action: "add" | "remove"
  features: readonly string[]
  options?: readonly string[]
  name?: string
}

export interface SetupClient {
  readonly serverId: string
  catalog: () => Promise<SetupCatalogDocument>
  status: () => Promise<SetupStatusDocument>
  plan: (request: SetupPlanRequest) => Promise<SetupPlanDocument>
  apply: (planId: string) => Promise<SetupPlanDocument>
  /** Reads Server-Sent Events until `signal` aborts or the server closes the stream. */
  events: (onEvent: (event: string, data: unknown) => void, signal: AbortSignal) => Promise<void>
}

/** An answer that is not a setup document, such as a 403 from the guard. */
export class SetupRequestError extends ConsoleRequestError {
  constructor(status: number, message: string) {
    super(status, message)
    this.name = "SetupRequestError"
  }
}

const setupSessionSchema = v.object({
  serverId: v.string(),
  token: v.string(),
})

const setupSupportSchema = v.object({
  detail: v.string(),
  display: v.optional(v.string()),
  guarantee: v.optional(v.string()),
  level: v.picklist(["native", "explicit", "unsupported", "unknown"]),
  option: v.optional(v.string()),
})

const setupFeatureStateSchema = v.object({
  enabled: v.picklist(["on", "off", "unknown"]),
  fix: v.optional(v.string()),
  id: v.string(),
  missingPackages: v.array(v.string()),
  reason: v.picklist(["config", "default", "implied"]),
  support: setupSupportSchema,
})

const setupStatusDocumentSchema = v.object({
  config: v.object({
    file: v.optional(v.string()),
    form: v.optional(v.string()),
    manual: v.optional(v.string()),
  }),
  features: v.array(setupFeatureStateSchema),
  framework: v.picklist(["vite", "nuxt", "none"]),
  host: v.object({
    name: v.string(),
    source: v.picklist(["config", "env", "default"]),
  }),
  packageManager: v.string(),
  root: v.string(),
})

const setupCatalogFeatureSchema = v.object({
  definition: v.optional(v.object({ dir: v.string() })),
  docs: v.string(),
  hosts: v.record(v.string(), setupSupportSchema),
  id: v.string(),
  summary: v.string(),
  title: v.string(),
})

const setupCatalogDocumentSchema = v.object({
  features: v.array(setupCatalogFeatureSchema),
  hosts: v.array(v.string()),
})

const setupChangeSchema = v.object({
  after: v.string(),
  before: v.optional(v.string()),
  diff: v.string(),
  kind: v.picklist(["create", "patch", "delete"]),
  path: v.string(),
})

const setupErrorSchema = v.object({
  code: v.string(),
  docs: v.optional(v.string()),
  fix: v.optional(v.string()),
  message: v.string(),
  why: v.optional(v.string(), ""),
})

const setupMissingSchema = v.object({
  choices: v.optional(v.array(v.union([v.string(), v.object({ id: v.string(), name: v.optional(v.string()) })]))),
  field: v.string(),
})

const setupPackagesSchema = v.object({
  command: v.optional(v.string()),
  devPackages: v.array(v.string()),
  packages: v.array(v.string()),
})

const setupPlanDocumentSchema = v.pipe(v.object({
  changes: v.optional(v.array(setupChangeSchema)),
  command: v.optional(v.string()),
  error: v.optional(setupErrorSchema),
  features: v.optional(v.array(v.string())),
  implied: v.optional(v.array(v.string())),
  install: v.optional(setupPackagesSchema),
  missing: v.optional(v.array(setupMissingSchema)),
  nextSteps: v.optional(v.array(v.string())),
  planId: v.optional(v.string()),
  rerun: v.optional(v.string()),
  restart: v.optional(v.boolean()),
  restartRequired: v.optional(v.boolean()),
  status: v.optional(v.picklist(["planned", "applied", "unchanged"])),
  turnedOff: v.optional(v.array(v.string())),
  uninstall: v.optional(setupPackagesSchema),
}), v.check(document => document.status !== undefined || document.error !== undefined))

/** The id of the running dev server. It changes when the server restarts. */
export async function readSetupSession(route: string): Promise<{ serverId: string, token: string }> {
  const response = await fetch(`${resolveProjectUrl(route)}/session`, { cache: "no-store", credentials: "same-origin", headers: { accept: "application/json", "x-vitehub-setup": "session" } })
  if (!response.ok) throw new SetupRequestError(response.status, (await response.text()) || `The Setup session answered ${response.status}.`)
  const payload: unknown = await response.json()
  const parsed = v.safeParse(setupSessionSchema, payload)
  if (!parsed.success) throw new SetupRequestError(response.status, "The Setup session response was not valid.")
  return parsed.output
}

export async function connectSetup(route: string): Promise<SetupClient> {
  const endpoint = resolveProjectUrl(route)
  const { serverId, token } = await readSetupSession(endpoint)
  const headers = { accept: "application/json", "x-vitehub-dev-token": token }
  const request = async <T>(path: string, schema: v.GenericSchema<unknown, T>, body?: unknown): Promise<T> => {
    const response = await fetch(`${endpoint}/${path}`, body === undefined
      ? { cache: "no-store", credentials: "same-origin", headers }
      : { body: JSON.stringify(body), cache: "no-store", credentials: "same-origin", headers: { ...headers, "content-type": "application/json" }, method: "POST" })
    const text = await response.text()
    let value: unknown
    try {
      value = JSON.parse(text)
    }
    catch {
      throw new SetupRequestError(response.status, text || `The Setup endpoint answered ${response.status}.`)
    }
    if (!response.ok && !(value && typeof value === "object" && "error" in value)) throw new SetupRequestError(response.status, text)
    const parsed = v.safeParse(schema, value)
    if (!parsed.success) throw new SetupRequestError(response.status, `The Setup ${path} response was not valid.`)
    return parsed.output
  }
  return {
    apply: async planId => await request("apply", setupPlanDocumentSchema, { planId }),
    catalog: async () => await request("catalog", setupCatalogDocumentSchema),
    events: async (onEvent, signal) => {
      const response = await fetch(`${endpoint}/events`, { cache: "no-store", credentials: "same-origin", headers: { ...headers, accept: "text/event-stream" }, signal })
      if (!response.ok || !response.body) throw new SetupRequestError(response.status, "The Setup event stream did not open.")
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ""
      while (true) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += value
        let end = buffer.indexOf("\n\n")
        while (end !== -1) {
          const block = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          const event = /^event: (.*)$/mu.exec(block)?.[1]
          const data = /^data: (.*)$/mu.exec(block)?.[1]
          if (event && data !== undefined) onEvent(event, JSON.parse(data))
          end = buffer.indexOf("\n\n")
        }
      }
    },
    plan: async body => await request("plan", setupPlanDocumentSchema, body),
    serverId,
    status: async () => await request("status", setupStatusDocumentSchema),
  }
}

/**
 * Waits until a dev server with another id answers, as after a restart, and returns its id. Returns undefined after
 * `timeout` milliseconds.
 */
export async function waitForSetupRestart(route: string, serverId: string, timeout = 90_000): Promise<string | undefined> {
  const endpoint = resolveProjectUrl(route)
  const end = Date.now() + timeout
  while (Date.now() < end) {
    await new Promise(done => setTimeout(done, 700))
    try {
      const session = await readSetupSession(endpoint)
      if (session.serverId !== serverId) return session.serverId
    }
    catch {
      // The server is down while it restarts.
    }
  }
  return undefined
}

/** `vitehub add` or `vitehub remove` with the request, as the page shows it before a plan exists. */
export function setupCommand(request: SetupPlanRequest): string {
  const quote = (value: string) => /^[\w@%+=:,./-]+$/u.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`
  return ["vitehub", request.action, ...request.features, ...(request.name ? [`--name=${request.name}`] : []), ...(request.options ?? []).map(option => `--option=${option}`), "--yes"].map(quote).join(" ")
}
