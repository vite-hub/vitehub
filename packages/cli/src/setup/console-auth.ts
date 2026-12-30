import childProcess from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { dirname, join } from "node:path"
import { parseArgs } from "node:util"

import { isLoopbackHostname } from "@vite-hub/internal/loopback"
import { consoleTeamHeader } from "@vite-hub/internal/operations"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { interactiveTerminal } from "../interactive.ts"
import { setupExitCodes, writeSetupError, writeSetupJson } from "./envelope.ts"

import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"

/** The hosted Console. `--console`, `VITEHUB_CONSOLE_URL`, and `vitehub({ console: { url } })` name a self-hosted one. */
export const defaultConsoleUrl = "https://console.vitehub.dev"

/** An API key for CI. It wins over the saved key for its origin, and `vitehub logout` does not remove it. */
export const consoleTokenVariable = "VITEHUB_CONSOLE_TOKEN"
export const consoleUrlVariable = "VITEHUB_CONSOLE_URL"
/** The team that a Console call acts on, by id or slug. `--team` sets it for one run. Only an account-wide key can name another team than its own. */
export const consoleTeamVariable = "VITEHUB_CONSOLE_TEAM"

/** The header that names the team of `--team` or `VITEHUB_CONSOLE_TEAM`. Empty without one, so the call acts on the default team of the key. */
export function consoleTeamHeaders(env: NodeJS.ProcessEnv): Record<string, string> {
  const team = env[consoleTeamVariable]?.trim()
  return team ? { [consoleTeamHeader]: team } : {}
}

const clientId = "vitehub-cli"

/** What `vitehub login` keeps for one Console. The file is readable only by its owner. */
export interface ConsoleCredential {
  token: string
  keyId: string
  user: { id: string, name: string, email?: string }
  team: { id: string, name: string }
  /** Milliseconds since 1970. */
  expiresAt: number
}

interface CredentialsFile {
  version: 1
  consoles: Record<string, ConsoleCredential>
}

/** `$XDG_CONFIG_HOME/vitehub/credentials.json`, else `~/.config/vitehub/credentials.json`. */
export function consoleCredentialsFile(env: NodeJS.ProcessEnv): string {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || env.USERPROFILE || homedir(), ".config")
  return join(base, "vitehub", "credentials.json")
}

async function readCredentials(file: string, signal?: AbortSignal): Promise<CredentialsFile> {
  const text = await readFile(file, { encoding: "utf8", signal }).catch((error: unknown) => {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") return undefined
    throw error
  })
  if (text === undefined) return { version: 1, consoles: {} }
  const parsed: unknown = JSON.parse(text)
  const consoles: unknown = parsed instanceof Object ? Reflect.get(parsed, "consoles") : undefined
  // SAFETY: Only `vitehub login` writes this file, with this shape.
  return { version: 1, consoles: consoles instanceof Object ? consoles as Record<string, ConsoleCredential> : {} }
}

async function writeCredentials(file: string, value: CredentialsFile): Promise<void> {
  await mkdir(dirname(file), { mode: 0o700, recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, file)
}

/** The origin of a Console URL. Plain `http` is accepted only for a Console on this machine. */
export function consoleOrigin(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] --console must be a URL, such as ${defaultConsoleUrl}. Got ${JSON.stringify(value)}.` })
  }
  const local = isLoopbackHostname(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] --console must be an https:// URL. Plain http:// is only for a Console on localhost. Got ${url.origin}.` })
  }
  return url.origin
}

type ConsoleContext = Pick<ViteHubCliContext, "cwd" | "env">

const consoleConfigExtensions = ["ts", "mts", "js", "mjs", "cts", "cjs"]
const consoleConfigPrefixes = ["nuxt.config", "vite.config", "vitehub.config"]

async function mayConfigureConsole(cwd: string): Promise<boolean> {
  const files: string[] = []
  for (const prefix of consoleConfigPrefixes) {
    for (const extension of consoleConfigExtensions) {
      const file = join(cwd, `${prefix}.${extension}`)
      if (existsSync(file)) {
        files.push(file)
        break
      }
    }
  }
  if (!files.length) return false
  for (const file of files) {
    const source = await readFile(file, "utf8").catch(() => "")
    if (/\b(?:console|root|rootDir)\b/u.test(source)) return true
  }
  return false
}

async function appConsole(context: ConsoleContext): Promise<string | undefined> {
  if (!await mayConfigureConsole(context.cwd)) return undefined
  const { readSetupProject } = await import("./project.ts")
  const project = await readSetupProject(context.cwd, context.env).catch(() => undefined)
  return project?.config?.ok ? project.config.site.consoleUrl : undefined
}

export async function selectConsole(context: ConsoleContext, flag?: string, signal?: AbortSignal) {
  const explicit = flag ?? context.env[consoleUrlVariable]
  return resolveConsole(context.env, explicit, explicit === undefined ? await appConsole(context) : undefined, signal)
}

/** Reads the key for an explicit Console or the saved-login fallback, without consulting app config. */
export async function readConsoleCredential(env: NodeJS.ProcessEnv, console?: string, signal?: AbortSignal) {
  return (await resolveConsole(env, console ?? env[consoleUrlVariable], undefined, signal)).credential
}

/** The key of a Console, with where it came from. `saved` is the login that `vitehub login` wrote. */
export type ResolvedCredential = { origin: string, token: string, source: "env" | "file", saved?: ConsoleCredential }

async function resolveConsole(env: NodeJS.ProcessEnv, explicit: string | undefined, app: string | undefined, signal?: AbortSignal): Promise<{ origin: string, credential?: ResolvedCredential }> {
  const file = await readCredentials(consoleCredentialsFile(env), signal)
  const saved = Object.keys(file.consoles)
  const origin = consoleOrigin(explicit ?? app ?? (saved.length === 1 ? saved[0]! : defaultConsoleUrl))
  const token = env[consoleTokenVariable]
  if (token && (explicit !== undefined || origin === defaultConsoleUrl)) return { origin, credential: { origin, source: "env", token } }
  const credential = file.consoles[origin]
  return credential ? { origin, credential: { origin, saved: credential, source: "file", token: credential.token } } : { origin }
}

function readArgs(args: string[], usage: string, extra: { console?: true, open?: true } = {}) {
  try {
    return parseArgs({
      args,
      options: {
        ...(extra.console ? { console: { type: "string" as const } } : {}),
        ...(extra.open ? { "no-open": { type: "boolean" as const, default: false } } : {}),
        help: { short: "h", type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
      strict: true,
    }).values as { console?: string, help: boolean, json: boolean, "no-open"?: boolean }
  }
  catch (error: unknown) {
    throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${error instanceof Error ? error.message : String(error)} Usage: ${usage}` })
  }
}

interface DeviceCode {
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete?: string
  expires_in: number
  interval: number
}

interface TokenAnswer {
  access_token: string
  expires_in: number
  key_id: string
  account_wide?: boolean
  team: { id: string, name: string }
  user: { id: string, name: string, email?: string }
}

async function postJson(context: ViteHubCliContext, url: string, body: object): Promise<{ status: number, headers: Headers, data: Record<string, unknown> }> {
  const response = await (context.fetch ?? fetch)(url, { body: JSON.stringify(body), headers: { accept: "application/json", "content-type": "application/json" }, method: "POST" })
  const data: unknown = await response.json().catch(() => ({}))
  return { data: data instanceof Object ? data as Record<string, unknown> : {}, headers: response.headers, status: response.status }
}

function loginFailed(origin: string, message: string) {
  return cliErrorDiagnostics.CLI_CONSOLE_LOGIN_FAILED({ console: origin, message })
}

const wait = (seconds: number) => new Promise(resolve => setTimeout(resolve, seconds * 1000))

/** A date as `13 Feb 2027`, in UTC. */
export const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })

function groupCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code
}

function approvalUrl(value: unknown, origin: string): string | undefined {
  if (typeof value !== "string") return
  const url = URL.parse(value)
  if (url && (url.protocol === "https:" || url.protocol === "http:") && url.origin === origin && !url.username && !url.password) return url.href
}

function openBrowser(url: string, output: ViteHubCliContext["stderr"]): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open"
  const child = childProcess.spawn(command, [url], { detached: true, shell: false, stdio: "ignore", windowsHide: true })
  child.once("error", () => output.write("Could not open the browser. Open the approval URL above.\n"))
  child.unref()
}

async function deviceLogin(origin: string, context: ViteHubCliContext, prompt: ViteHubCliContext["stdout"], open: boolean): Promise<TokenAnswer> {
  const started = await postJson(context, `${origin}/api/auth/device/code`, { client_id: clientId, client_name: `vitehub CLI on ${hostname()}` }).catch((error: unknown) => {
    throw loginFailed(origin, `The Console did not answer: ${error instanceof Error ? error.message : String(error)}`)
  })
  if (started.status !== 200 || typeof started.data.device_code !== "string") {
    throw loginFailed(origin, `The Console answered ${started.status} to the device code request${typeof started.data.error === "string" ? ` (${started.data.error})` : ""}. Is ${origin} a ViteHub Console?`)
  }
  // SAFETY: The Console's device flow answers RFC 8628 fields; device_code was checked above.
  const code = started.data as unknown as DeviceCode
  const url = approvalUrl(code.verification_uri, origin)
  const completeUrl = approvalUrl(code.verification_uri_complete, origin)
  if (!url) throw loginFailed(origin, "The Console did not return a valid approval URL on its origin.")
  prompt.write(`Open ${url} and enter the code ${groupCode(code.user_code)}\n`)
  if (completeUrl) prompt.write(`Or open ${completeUrl}\n`)
  if (open) openBrowser(completeUrl ?? url, prompt)
  prompt.write("Waiting for approval...\n")
  let interval = Number.isFinite(code.interval) ? code.interval : 5
  const deadline = Date.now() + code.expires_in * 1000
  while (Date.now() < deadline) {
    await wait(interval)
    const answer = await postJson(context, `${origin}/api/auth/cli/token`, { client_id: clientId, device_code: code.device_code })
    if (answer.status === 200 && typeof answer.data.access_token === "string") {
      // SAFETY: The Console's `/cli/token` answer, with the access token checked above.
      return answer.data as unknown as TokenAnswer
    }
    if (answer.status === 429) {
      interval = Math.max(interval, Number(answer.headers.get("retry-after")) || 60)
      continue
    }
    const error = answer.data.error
    if (error === "authorization_pending") continue
    if (error === "slow_down") {
      interval += 5
      continue
    }
    if (error === "access_denied") throw loginFailed(origin, "The sign-in was denied in the browser.")
    if (error === "expired_token") break
    throw loginFailed(origin, `The Console answered ${answer.status}${typeof error === "string" ? ` (${error})` : ""}.`)
  }
  throw loginFailed(origin, "The code expired before anyone approved it.")
}

const loginUsage = "vitehub login [--console <url>] [--no-open] [--json]"

export const loginCommand: ViteHubCliCommand = {
  description: `Sign in to a ViteHub Console and save an API key for this machine. It uses the device flow. The default Console is ${defaultConsoleUrl}; --console, ${consoleUrlVariable}, or console.url in the app config names another.`,
  group: "console",
  name: "login",
  usage: loginUsage,
  run: async (args, context) => {
    const json = args.includes("--json")
    try {
      const values = readArgs(args, loginUsage, { console: true, open: true })
      if (values.help) {
        context.stdout.write(`Usage: ${loginUsage}\n\n${loginCommand.description}\n`)
        return setupExitCodes.done
      }
      const origin = consoleOrigin(values.console ?? context.env[consoleUrlVariable] ?? await appConsole(context) ?? defaultConsoleUrl)
      const interactive = !json && !values["no-open"] && interactiveTerminal(context.env)
      const answer = await deviceLogin(origin, context, json ? context.stderr : context.stdout, interactive)
      const file = consoleCredentialsFile(context.env)
      const saved = await readCredentials(file)
      const credential: ConsoleCredential = { expiresAt: Date.now() + answer.expires_in * 1000, keyId: answer.key_id, team: answer.team, token: answer.access_token, user: answer.user }
      await writeCredentials(file, { version: 1, consoles: { ...saved.consoles, [origin]: credential } })
      const accountWide = answer.account_wide === true
      const result = { accountWide, console: origin, expiresAt: new Date(credential.expiresAt).toISOString(), file, team: credential.team, user: credential.user }
      if (json) writeSetupJson(context, result)
      else context.stdout.write(`Signed in to ${origin} as ${credential.user.name}${credential.user.email ? ` (${credential.user.email})` : ""} in team ${credential.team.name}.\n${accountWide ? `The key works on every team that you are in, and team ${credential.team.name} is its default. Put --team <id|slug> before the command to act on another. Revoke the key in the Console if it leaks.\n` : ""}The API key expires on ${dateFormat.format(new Date(credential.expiresAt))}. Saved in ${file}.\n\nNext, paste this into your coding agent:\n  Set up ViteHub for me on ${origin}. Fetch https://vitehub.dev/docs/console/agent-setup.md and follow it.\n`)
      if (context.env[consoleTokenVariable]) context.stderr.write(`[vitehub] ${consoleTokenVariable} is set, so commands use it instead of this key.\n`)
      return setupExitCodes.done
    }
    catch (error: unknown) {
      return writeSetupError(context, json, error)
    }
  },
}

const logoutUsage = "vitehub logout [--console <url>] [--json]"

export const logoutCommand: ViteHubCliCommand = {
  description: "Revoke the API key of `vitehub login` and remove it from this machine. The Console stops accepting the key.",
  group: "console",
  name: "logout",
  usage: logoutUsage,
  run: async (args, context) => {
    const json = args.includes("--json")
    try {
      const values = readArgs(args, logoutUsage, { console: true })
      if (values.help) {
        context.stdout.write(`Usage: ${logoutUsage}\n\n${logoutCommand.description}\n`)
        return setupExitCodes.done
      }
      const file = consoleCredentialsFile(context.env)
      const saved = await readCredentials(file)
      const { credential } = await selectConsole({ ...context, env: { ...context.env, [consoleTokenVariable]: undefined } }, values.console)
      if (!credential) {
        if (json) writeSetupJson(context, { removed: false })
        else context.stdout.write("Not signed in.\n")
        return setupExitCodes.done
      }
      const response = await (context.fetch ?? fetch)(`${credential.origin}/api/api-keys/current`, { headers: { authorization: `Bearer ${credential.token}` }, method: "DELETE" }).catch(() => undefined)
      const revoked = response !== undefined && (response.status === 204 || response.status === 401 || response.status === 404)
      const { [credential.origin]: _removed, ...consoles } = saved.consoles
      await writeCredentials(file, { version: 1, consoles })
      if (json) writeSetupJson(context, { console: credential.origin, removed: true, revoked })
      else {
        context.stdout.write(`Signed out of ${credential.origin}.\n`)
        if (!revoked) context.stderr.write("[vitehub] The Console did not revoke the key. Revoke it in Account settings, under API keys.\n")
      }
      if (context.env[consoleTokenVariable]) context.stderr.write(`[vitehub] ${consoleTokenVariable} is still set. Unset it to sign out completely.\n`)
      return setupExitCodes.done
    }
    catch (error: unknown) {
      return writeSetupError(context, json, error)
    }
  },
}
