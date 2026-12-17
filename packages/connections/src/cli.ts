import { createServer } from "node:http"
import { spawn } from "node:child_process"
import { constants } from "node:fs"
import { open, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { chatgptTransferSchema } from "./internal/chatgpt-transfer.ts"

import * as v from "valibot"

import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { askOnTerminal, requireViteHubDevServerUrl } from "@vite-hub/internal/cli"
import { readConsoleSigningKey, signConsoleRequest } from "@vite-hub/internal/console-signature"
import { isViteHubSecretEqual } from "@vite-hub/internal/secret"
import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"

import { isLoopbackHost } from "./api-key.ts"
import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { CONNECTIONS_ROUTE } from "./route.ts"

import type { ViteHubCliContext, ViteHubCliContributor, ViteHubCliFeature } from "@vite-hub/internal/cli"
import type { ConnectionApproval, ConnectionInspection } from "./types.ts"

type CliContext = Pick<ViteHubCliContext, "env" | "stderr" | "stdout"> & Partial<Pick<ViteHubCliContext, "rootDir">>

export interface ConnectionsCliOptions {
  /** Asks a yes or no question. Defaults to the terminal, and to no answer without one. */
  confirm?: (question: string) => Promise<boolean>
  fetch?: typeof fetch
  /** Browser opener. Pass false for non-interactive callers. */
  openBrowser?: false | ((url: string) => Promise<void>)
  /** Input for `set-key`. Defaults to `process.stdin`. */
  stdin?: AsyncIterable<string | Uint8Array> & { isTTY?: boolean }
  /** Seconds to wait for the loopback callback. Defaults to the time that the authorization link works, 10 minutes. */
  timeout?: number
  /** Seconds to wait for each answer of the app. Defaults to 30, or 120 for OAuth completion. */
  requestTimeout?: number
}

interface ParsedArgs {
  credentials: Headers
  signingKey: ReturnType<typeof readConsoleSigningKey>
  flags: Map<string, string | true>
  json: boolean
  positionals: string[]
  url: string
}

const errorBody = v.object({ code: v.optional(v.string()), fix: v.optional(v.string()), message: v.optional(v.string()) })

const valueFlags = new Set(["--before", "--cookie", "--file", "--name", "--port", "--status", "--url"])

function parse(args: string[], context: CliContext): ParsedArgs {
  const env = context.env
  const flags = new Map<string, string | true>()
  const positionals: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!
    if (!argument.startsWith("-")) {
      positionals.push(argument)
      continue
    }
    const separator = argument.indexOf("=")
    const flag = separator < 0 ? argument : argument.slice(0, separator)
    const inline = separator < 0 ? undefined : argument.slice(separator + 1)
    if ((flag === "--yes" || flag === "-y") && inline !== undefined) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: `${flag} does not take a value.` })
    if (flag === "-h" || flag === "--help" || flag === "--json" || flag === "--yes" || flag === "-y") {
      flags.set(flag === "-h" ? "--help" : flag === "-y" ? "--yes" : flag, true)
      continue
    }
    if (flag === "--confirm") throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: "--confirm <name> is now --yes. Run the command again with --yes, or without it in a terminal to answer the question." })
    if (!valueFlags.has(flag)) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: `Unknown option: ${flag}.` })
    const value = inline ?? args[index + 1]
    if (!value || (inline === undefined && value.startsWith("-"))) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: `Missing value for ${flag}.` })
    if (inline === undefined) index += 1
    flags.set(flag, value)
  }
  const url = stringFlag(flags.get("--url")) ?? (env.VITEHUB_CONNECTIONS_URL || undefined)
  const credentials = new Headers()
  const cookie = stringFlag(flags.get("--cookie")) ?? env.VITEHUB_CONNECTIONS_COOKIE
  if (cookie) credentials.set("cookie", cookie)
  return {
    credentials,
    signingKey: cookie ? undefined : readConsoleSigningKey(env),
    flags,
    json: flags.has("--json"),
    positionals,
    get url() {
      return url ?? devServerUrl(context)
    },
  }
}

function devServerUrl(context: CliContext): string {
  const roots = context.rootDir ? [...new Set([context.rootDir, resolveViteHubProjectRoot(context.rootDir)])] : []
  return requireViteHubDevServerUrl(roots, context.env, "connections")
}

function stringFlag(value: string | true | undefined): string | undefined {
  return value === true ? undefined : value
}

function flag(parsed: ParsedArgs, name: string): string | undefined {
  const value = parsed.flags.get(name)
  return stringFlag(value)
}

function appUrl(parsed: ParsedArgs): URL {
  let url: URL
  try {
    url = new URL(parsed.url)
  }
  catch {
    throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: `Invalid --url: ${parsed.url}.` })
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: "--url must use http or https." })
  return url
}

function managementUrl(base: URL, suffix = ""): URL {
  const endpoint = new URL(base)
  const basePath = endpoint.pathname.replace(/\/+$/, "")
  endpoint.pathname = `${basePath}${CONNECTIONS_ROUTE}${suffix}`
  endpoint.search = ""
  endpoint.hash = ""
  return endpoint
}

function isLoopback(url: URL): boolean {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]"
}

const instantSchema = v.pipe(v.string(), v.isoTimestamp(), v.transform(value => new Date(value)))
const inspectionSchema = v.object({
  connectedAt: v.optional(instantSchema),
  refreshedAt: v.optional(instantSchema),
  mcp: v.optional(v.string()),
  docs: v.optional(v.string()),
  expiresAt: v.optional(instantSchema),
  chatgpt: v.optional(v.object({ clientId: v.optional(v.string()), hostId: v.string(), plan: v.picklist(["enabled", "disabled"]) })),
  account: v.optional(v.looseObject({ email: v.optional(v.string()), handle: v.optional(v.string()), id: v.string() })),
  actions: v.array(v.looseObject({ highRisk: v.boolean(), id: v.string(), method: v.string(), write: v.boolean() })),
  credential: v.picklist(["api-key", "app-password", "federated", "oauth2", "chatgpt"]),
  keySource: v.optional(v.picklist(["fallback", "stored"])),
  keyError: v.optional(v.string()),
  name: v.string(),
  provider: v.string(),
  scopes: v.looseObject({ declared: v.array(v.string()), granted: v.array(v.string()), missing: v.array(v.string()) }),
  status: v.picklist(["connected", "disconnected", "reauth_required", "revoked"]),
})
const approvalSchema = v.looseObject({
  action: v.string(), actor: v.string(), createdAt: instantSchema, id: v.string(), input: v.unknown(), name: v.string(),
  status: v.picklist(["approved", "denied", "executed", "failed", "pending"]),
})
const connectionResponse = v.looseObject({ connection: inspectionSchema })
const approvalResponse = v.looseObject({ approval: approvalSchema, result: v.optional(v.unknown()) })
const authorizationResponse = v.looseObject({ expiresAt: v.pipe(v.string(), v.isoTimestamp()), state: v.string(), url: v.pipe(v.string(), v.url()) })
const activityResponse = v.looseObject({ activity: v.array(v.looseObject({
  action: v.string(), actor: v.looseObject({ id: v.string(), kind: v.string() }), id: v.string(),
  operation: v.optional(v.string()), outcome: v.string(), timestamp: v.string(),
})) })

const managementRouteFix = "If the management route is not mounted, set `connections: { management: true }` in the production build. See https://vitehub.dev/docs/connections/server-api#management-routes."

function statusFix(status: number, code: string | undefined): string | undefined {
  if (status === 401 || status === 403) return "Set VITEHUB_CONSOLE_PRIVATE_KEY_<NAME> to the private key of a VITEHUB_CONSOLE_KEY_<NAME> of the app, or pass --cookie (or set VITEHUB_CONNECTIONS_COOKIE) with a session that the app's Connections actor accepts."
  if (status === 404 && !code) return managementRouteFix
  return undefined
}

async function request<T>(parsed: ParsedArgs, options: ConnectionsCliOptions, body: Record<string, unknown>, schema: v.BaseSchema<unknown, T, v.BaseIssue<unknown>>, redirect: RequestInit["redirect"] = "manual"): Promise<T> {
  const base = appUrl(parsed)
  const endpoint = managementUrl(base)
  const seconds = options.requestTimeout ?? (body.action === "complete" ? 120 : 30)
  let response: Response
  let text: string
  try {
    const payload = JSON.stringify(body)
    const init: RequestInit = {
      body: payload,
      headers: {
        ...Object.fromEntries(parsed.credentials),
        ...(parsed.signingKey ? await signConsoleRequest({ body: payload, caller: { via: "cli" }, key: parsed.signingKey, method: "POST", url: endpoint }) : {}),
        "content-type": "application/json",
        origin: base.origin,
      },
      method: "POST",
      redirect,
      signal: AbortSignal.timeout(seconds * 1_000),
    }
    response = await (options.fetch ?? fetch)(endpoint, init)
    text = await response.text()
  }
  catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw connectionsErrorDiagnostics.CONNECTIONS_CLI_SERVER_UNREACHABLE({ problem: `${endpoint.origin} did not answer in ${seconds} seconds. If the server is restarting, wait until it is ready, then run the command again.` })
    }
    throw connectionsErrorDiagnostics.CONNECTIONS_CLI_SERVER_UNREACHABLE({ problem: `Could not reach ${endpoint.origin}. Start the development server, or pass --url.` })
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    if (response.status !== 404) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_SERVER_UNREACHABLE({ problem: `${endpoint.href} returned ${response.status} without a Connections response. Check that the app uses Connections and that the management API is mounted.` })
  }
  if (!response.ok) {
    const parsedError = v.safeParse(v.object({ error: errorBody }), value)
    const topLevel = v.safeParse(errorBody, value)
    const error = parsedError.success ? parsedError.output.error : topLevel.success ? topLevel.output : undefined
    if (response.status === 404 && error?.code === "CONSOLE_NOT_FOUND") throw connectionsErrorDiagnostics.CONNECTIONS_CLI_MANAGEMENT_OFF({ origin: endpoint.origin })
    const fix = error?.fix ?? statusFix(response.status, error?.code)
    throw connectionsErrorDiagnostics.CONNECTIONS_CLI_REQUEST_FAILED({ problem: `${error?.message ?? `Request failed with ${response.status}.`}${error?.code ? ` (${error.code})` : ""}${fix ? `\n${fix}` : ""}` })
  }
  const result = v.safeParse(schema, value)
  if (!result.success) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_SERVER_UNREACHABLE({ problem: `${endpoint.href} returned an invalid Connections response.` })
  return result.output
}

function write(context: CliContext, parsed: ParsedArgs, value: unknown, text: () => string): void {
  context.stdout.write(parsed.json ? `${JSON.stringify(value, null, 2)}\n` : `${text()}\n`)
}

function describeConnection(connection: ConnectionInspection): string {
  const lines = [
    `${connection.name}  ${connection.provider}  ${connection.status}${connection.account?.email ? `  ${connection.account.email}` : ""}${connection.account?.handle ? `  @${connection.account.handle}  ${connection.account.id}` : ""}`,
  ]
  if (connection.chatgpt) lines.push(`  plan: ${connection.chatgpt.plan}`, `  expires: ${connection.expiresAt?.toISOString() ?? "none"}`, `  host: ${connection.chatgpt.hostId}`, `  client: ${connection.chatgpt.clientId ?? "not registered"}`)
  if (connection.credential === "federated") lines.push(`  signed by the host: ${connection.account?.id}`)
  if (connection.keySource === "fallback") lines.push(connection.keyError ? `  key: provider fallback failed (${connection.keyError})` : "  key: provider fallback")
  if (connection.scopes.missing.length) lines.push(`  missing scopes: ${connection.scopes.missing.join(" ")}`)
  return lines.join("\n")
}

function describeApproval(approval: ConnectionApproval): string {
  return `${approval.id}  ${approval.status}  ${approval.name}  ${approval.action}  ${approval.actor}  ${approval.createdAt.toISOString()}`
}

function warnMissingCodex(connection: ConnectionInspection, parsed: ParsedArgs, context: CliContext): void {
  if (connection.credential !== "chatgpt" || !isLoopback(appUrl(parsed))) return
  try {
    createRequire(join(context.rootDir ?? process.cwd(), "package.json")).resolve("@openai/codex/bin/codex.js")
  }
  catch {
    context.stderr.write("Codex is not installed in this app, so an Agent with the ChatGPT gateway cannot answer. Run `pnpm add @openai/codex`, then restart the server. The gateway does not use a codex command from PATH.\n")
  }
}

async function readKey(options: ConnectionsCliOptions): Promise<string> {
  const stdin = options.stdin ?? process.stdin
  if (stdin.isTTY) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: "Pipe the key on stdin, for example: printf %s \"$KEY\" | vitehub connections set-key <name>" })
  const decoder = new TextDecoder()
  let text = ""
  for await (const chunk of stdin) text += v.is(v.string(), chunk) ? chunk : decoder.decode(chunk, { stream: true })
  text += decoder.decode()
  const key = text.trim()
  if (!key) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: "The key on stdin is empty." })
  return key
}

function requireName(parsed: ParsedArgs, command: string): string {
  const name = parsed.positionals[0]
  if (!name) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: `${command} requires a Connection name.` })
  return name
}

function port(parsed: ParsedArgs): number {
  const value = flag(parsed, "--port")
  if (value === undefined) return 0
  const result = Number(value)
  if (!Number.isSafeInteger(result) || result < 1 || result > 65_535) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: "--port requires a TCP port." })
  return result
}

async function openBrowser(url: string): Promise<void> {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open"
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, [url], { stdio: "ignore" })
    child.once("error", reject)
    child.once("exit", code => code === 0 ? resolve() : reject(new Error("Browser unavailable")))
  })
}

type Callback = { code?: string, error?: string, clientId?: string, state: string }

async function connectLoopback(name: string, parsed: ParsedArgs, context: CliContext, options: ConnectionsCliOptions): Promise<ConnectionInspection> {
  let resolveCallback!: (value: Callback) => void
  let rejectCallback!: (error: Error) => void
  const callback = new Promise<Callback>((resolve, reject) => {
    resolveCallback = resolve
    rejectCallback = reject
  })
  let expectedState: string | undefined
  const server = createServer((incoming, outgoing) => {
    const url = new URL(incoming.url ?? "/", "http://127.0.0.1")
    if (url.pathname !== "/callback") {
      outgoing.writeHead(404).end()
      return
    }
    const state = url.searchParams.get("state")
    const code = url.searchParams.get("code")
    const done = (status: number, message: string) => outgoing.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(`${message}\n`)
    const error = url.searchParams.get("error")
    if (!state || (!code && !error) || !isViteHubSecretEqual(state, expectedState)) {
      done(400, "The authorization response does not match this request.")
      return
    }
    done(200, "Authorization received. You can close this tab and return to the terminal.")
    resolveCallback({ code: code ?? undefined, error: error ?? undefined, clientId: url.searchParams.get("client_id") ?? undefined, state })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port(parsed), "127.0.0.1", () => resolve())
  })
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const address = server.address()
    if (!address || v.is(v.string(), address)) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_CALLBACK_FAILED({ problem: "Could not start the loopback callback server." })
    const redirectUri = `http://127.0.0.1:${address.port}/callback`
    const authorization = await request(parsed, options, { action: "authorize", name, redirectUri }, authorizationResponse)
    expectedState = authorization.state
    const expiresAt = new Date(authorization.expiresAt)
    const until = expiresAt.toTimeString().slice(0, 5)
    timeout = setTimeout(
      () => rejectCallback(connectionsErrorDiagnostics.CONNECTIONS_CLI_CALLBACK_FAILED({ problem: `The browser did not return to ${redirectUri} before ${until}, when the link expired. Run \`vitehub connections connect ${name}\` again.` })),
      options.timeout === undefined ? Math.max(0, expiresAt.getTime() - Date.now()) : options.timeout * 1_000,
    )
    const minutes = Math.round((expiresAt.getTime() - Date.now()) / 60_000)
    context.stderr.write(`Open this URL to connect "${name}":\n\n  ${authorization.url}\n\nThe link works one time, until ${until} (${minutes} minutes).\nWaiting for ${redirectUri} ...\n`)
    const forward = () => context.stderr.write(`If the browser runs on another computer, forward port ${address.port} first. On that computer, run:\n\n  ssh -N -L ${address.port}:127.0.0.1:${address.port} <user>@<this computer>\n\n`)
    if (context.env.SSH_CONNECTION) forward()
    else if (options.openBrowser !== false) void (options.openBrowser ?? openBrowser)(authorization.url).catch(forward)
    const result = await callback
    return (await request(parsed, options, { action: "complete", ...result }, connectionResponse)).connection
  }
  finally {
    clearTimeout(timeout)
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

function transferFile(parsed: ParsedArgs): string {
  const path = flag(parsed, "--file")
  if (!path) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: "Credential transfer requires --file <path>. Tokens are never printed." })
  const url = appUrl(parsed)
  if (url.protocol !== "https:" && !isLoopback(url)) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_TRANSPORT_INSECURE({ problem: "Credential transfer requires HTTPS or a loopback host." })
  if (process.platform === "win32") throw connectionsErrorDiagnostics.CONNECTIONS_CLI_TRANSPORT_INSECURE({ problem: "Credential transfer requires owner-only POSIX file permissions." })
  return path
}

type Command = (parsed: ParsedArgs, context: CliContext, options: ConnectionsCliOptions) => Promise<number | void>

const commands: Record<string, { description: string, run: Command, usage: string }> = {
  list: {
    description: "List Connections and their status.",
    usage: "vitehub connections list [--url <app>] [--json]",
    async run(parsed, context, options) {
      const { connections } = await request(parsed, options, { action: "list" }, v.looseObject({ connections: v.array(inspectionSchema) }))
      write(context, parsed, connections, () => connections.length ? connections.map(describeConnection).join("\n") : "No Connections found.")
    },
  },
  inspect: {
    description: "Show one Connection: account, scopes, actions, and its docs.",
    usage: "vitehub connections inspect <name> [--url <app>] [--json]",
    async run(parsed, context, options) {
      const { connection } = await request(parsed, options, { action: "inspect", name: requireName(parsed, "inspect") }, connectionResponse)
      warnMissingCodex(connection, parsed, context)
      write(context, parsed, connection, () => [
        describeConnection(connection),
        `  granted scopes: ${connection.scopes.granted.join(" ") || "none"}`,
        ...connection.actions.map(action => `  ${action.write ? "write" : "read "}  ${action.id}${action.highRisk ? "  high risk" : ""}`),
        ...(connection.docs ? ["", connection.docs.trim()] : []),
      ].join("\n"))
    },
  },
  connect: {
    description: "Grant access to a Connection with the provider OAuth flow.",
    usage: "vitehub connections connect <name> [--url <app>] [--port <port>] [--json]",
    async run(parsed, context, options) {
      const name = requireName(parsed, "connect")
      const base = appUrl(parsed)
      if (!isLoopback(base)) {
        const url = managementUrl(base, `/connect/${encodeURIComponent(name)}`)
        write(context, parsed, { url: url.href }, () => `Open this URL while signed in to the app:\n\n  ${url.href}`)
        return
      }
      const connection = await connectLoopback(name, parsed, context, options)
      warnMissingCodex(connection, parsed, context)
      write(context, parsed, connection, () => `Connected. ${describeConnection(connection)}`)
    },
  },
  export: {
    description: "Move a ChatGPT grant into a protected file for transfer to another host.",
    usage: "vitehub connections export <name> --file <path> [--url <app>]",
    async run(parsed, context, options) {
      const name = requireName(parsed, "export")
      const path = transferFile(parsed)
      const file = await open(path, "wx", 0o600)
      let complete = false
      try {
        const result = await request(parsed, options, { action: "chatgpt-export", name }, v.object({ credential: chatgptTransferSchema }), "error")
        await file.writeFile(JSON.stringify(result.credential))
        await file.sync()
        complete = true
      }
      finally {
        await file.close()
        if (!complete) await rm(path, { force: true })
      }
      context.stdout.write(`Grant moved to ${path}. Transfer it over SSH, import it on the destination, then delete the file. This host can no longer use the grant.\n`)
    },
  },
  import: {
    description: "Import a ChatGPT credential file and take ownership of refreshes.",
    usage: "vitehub connections import <name> --file <path> [--url <app>]",
    async run(parsed, context, options) {
      const name = requireName(parsed, "import")
      const path = transferFile(parsed)
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      let credential: unknown
      try {
        const info = await file.stat()
        if (!info.isFile() || info.size > 60 * 1024 || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_CREDENTIAL_FILE_INVALID({ problem: "Use an owner-only credential file, at most 60 KiB. Run chmod 600 on the file." })
        try { credential = JSON.parse(await file.readFile("utf8")) }
        catch { throw connectionsErrorDiagnostics.CONNECTIONS_CLI_CREDENTIAL_FILE_INVALID({ problem: "Invalid ChatGPT credential file." }) }
        if (!v.is(chatgptTransferSchema, credential)) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_CREDENTIAL_FILE_INVALID({ problem: "Invalid ChatGPT credential file." })
      }
      finally { await file.close() }
      const { connection } = await request(parsed, options, { action: "chatgpt-import", name, credential }, connectionResponse, "error")
      write(context, parsed, connection, () => `Imported. ${describeConnection(connection)}\nDelete the transferred credential file.`)
    },
  },
  models: {
    description: "List models available to a ChatGPT plan Connection.",
    usage: "vitehub connections models <name> [--url <app>] [--json]",
    async run(parsed, context, options) {
      const { models } = await request(parsed, options, { action: "chatgpt-models", name: requireName(parsed, "models") }, v.object({ models: v.array(v.object({ id: v.string(), name: v.string() })) }))
      write(context, parsed, models, () => models.map(model => `${model.id}  ${model.name}`).join("\n"))
    },
  },
  "set-key": {
    description: "Set the key of an API key Connection from stdin.",
    usage: "vitehub connections set-key <name> [--url <app>] [--json] < key",
    async run(parsed, context, options) {
      const name = requireName(parsed, "set-key")
      const base = appUrl(parsed)
      if (base.protocol !== "https:" && !isLoopbackHost(base.hostname)) {
        throw connectionsErrorDiagnostics.CONNECTIONS_CLI_TRANSPORT_INSECURE({ problem: `set-key sends the key only over HTTPS or to a loopback host. Refusing ${base.origin}.` })
      }
      const key = await readKey(options)
      const { connection } = await request(parsed, options, { action: "set-key", key, name }, connectionResponse, "error")
      write(context, parsed, connection, () => `Key stored. ${describeConnection(connection)}`)
    },
  },
  activity: {
    description: "Show audited calls, refreshes, and denials for a Connection.",
    usage: "vitehub connections activity <name> [--before <id>] [--url <app>] [--json]",
    async run(parsed, context, options) {
      const before = flag(parsed, "--before")
      const { activity } = await request(parsed, options, {
        action: "activity",
        name: requireName(parsed, "activity"),
        before,
      }, activityResponse)
      write(context, parsed, activity, () => activity.length
        ? activity.map(entry => `${entry.timestamp}  ${entry.outcome}  ${entry.action}${entry.operation ? `  ${entry.operation}` : ""}  ${entry.actor.kind}:${entry.actor.id}  ${entry.id}`).join("\n")
        : "No activity.")
    },
  },
  approvals: {
    description: "List, approve, or deny writes that wait for approval.",
    usage: "vitehub connections approvals [approve|deny <id>] [--name <name>] [--status <status>] [--before <id>] [--url <app>] [--json]",
    async run(parsed, context, options) {
      const [subcommand, id] = parsed.positionals
      if (subcommand === "approve" || subcommand === "deny") {
        if (!id) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: `approvals ${subcommand} requires an approval id.` })
        if (subcommand === "approve") {
          const result = await request(parsed, options, { action: "approve", id }, approvalResponse)
          write(context, parsed, result, () => describeApproval(result.approval))
          return result.approval.status === "failed" ? 1 : undefined
        }
        const result = await request(parsed, options, { action: "deny", id }, approvalResponse)
        write(context, parsed, result, () => describeApproval(result.approval))
        return
      }
      if (subcommand) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: `Unknown approvals command: ${subcommand}.` })
      const name = flag(parsed, "--name")
      const page = await request(parsed, options, {
        action: "approvals",
        before: flag(parsed, "--before"),
        name,
        status: flag(parsed, "--status") ?? "pending",
      }, v.looseObject({ approvals: v.array(approvalSchema), nextCursor: v.optional(v.string()) }))
      write(context, parsed, page, () => [
        page.approvals.length ? page.approvals.map(describeApproval).join("\n") : "No approvals.",
        ...(page.nextCursor ? [`Next page: repeat this command with --before ${page.nextCursor}.`] : []),
      ].join("\n"))
    },
  },
  "rotate-key": {
    description: "Re-encrypt stored tokens with the current key of VITEHUB_CONNECTIONS_KEYS.",
    usage: "vitehub connections rotate-key [--url <app>] [--json]",
    async run(parsed, context, options) {
      const { rotation } = await request(parsed, options, { action: "rotate-key" }, v.object({ rotation: v.object({ rotated: v.number(), skipped: v.number() }) }))
      write(context, parsed, rotation, () => `Re-encrypted ${rotation.rotated} stored ${rotation.rotated === 1 ? "value" : "values"} with the current key. ${rotation.skipped} already used it. When the deployed app runs without errors, remove the previous key from VITEHUB_CONNECTIONS_KEYS.`)
    },
  },
  revoke: {
    description: "Revoke the provider grant and delete the stored token.",
    usage: "vitehub connections revoke <name> [--yes] [--url <app>] [--json]",
    async run(parsed, context, options) {
      const name = requireName(parsed, "revoke")
      if (!parsed.flags.has("--yes")) {
        const question = `Revoke the Connection "${name}" at ${parsed.url}? The provider grant and the stored token are deleted. [y/N] `
        const confirmed = options.confirm ? await options.confirm(question) : (process.stdin.isTTY && process.stderr.isTTY) ? await askOnTerminal(question) : false
        if (!confirmed) throw connectionsErrorDiagnostics.CONNECTIONS_CLI_ARGUMENTS_INVALID({ problem: `connections revoke deletes the token of "${name}" and was not confirmed. Answer y in a terminal, or run it again with --yes.` })
      }
      const { connection } = await request(parsed, options, { action: "revoke", name }, connectionResponse)
      write(context, parsed, connection, () => `Revoked. ${describeConnection(connection)}`)
    },
  },
}

function usage(): string {
  return [
    "Usage: vitehub connections <command> [options]",
    "",
    "Manage Connections through the app management API.",
    "",
    ...Object.values(commands).map(command => `  ${command.usage}`),
    "",
    "Options:",
    "  --url <url>   App URL, including its base path. Defaults to VITEHUB_CONNECTIONS_URL, then the running dev server of this project.",
    "  --cookie <value>  App session cookie (or VITEHUB_CONNECTIONS_COOKIE) that the app's Connections actor accepts.",
    "  Without --cookie, VITEHUB_CONSOLE_PRIVATE_KEY_<NAME> signs the request. The app accepts the matching VITEHUB_CONSOLE_KEY_<NAME>.",
    "  --port <port> Loopback callback port for connect. The OAuth client must allow http://127.0.0.1:<port>/callback.",
    "  --json        Print JSON.",
    "",
  ].join("\n")
}

/** Run one Connections CLI command. */
export async function runConnectionsCli(command: string, args: string[], context: CliContext, options: ConnectionsCliOptions = {}): Promise<number> {
  try {
    const parsed = parse(args, context)
    const entry = Object.hasOwn(commands, command) ? commands[command] : undefined
    if (!entry || parsed.flags.has("--help")) {
      context.stdout.write(usage())
      return entry ? 0 : 1
    }
    return (await entry.run(parsed, context, options)) ?? 0
  }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "INTERNAL_DEV_SERVER_NOT_FOUND") {
      context.stderr.write(`${formatRuntimeDiagnosticError(error)}\n`)
    }
    else {
      const fix = connectionsErrorDiagnostics.is(error) && error.code.startsWith("CONNECTIONS_CLI_") ? error.fix : undefined
      const code = connectionsErrorDiagnostics.is(error) && error.code === "CONNECTIONS_CLI_MANAGEMENT_OFF" ? ` (${error.code})` : ""
      context.stderr.write(`${error instanceof Error ? error.message : String(error)}${code}\n${fix ? `Fix: ${fix}\n` : ""}`)
    }
    return 1
  }
}

/** CLI namespace that `vitehub connections` uses. */
export function createConnectionsCliContributor(options: ConnectionsCliOptions = {}): ViteHubCliContributor {
  const features: ViteHubCliFeature[] = Object.entries(commands).map(([name, command]) => ({
    description: command.description,
    name,
    run: (args, context) => runConnectionsCli(name, args, context, options),
    usage: command.usage,
  }))
  return {
    namespaces: [{ description: "Manage Connections, API keys, approvals, and activity.", features, name: "connections" }],
  }
}
