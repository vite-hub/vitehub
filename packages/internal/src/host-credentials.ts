import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { isRecord } from "./object.ts"

export type CredentialHost = "cloudflare" | "vercel" | "netlify" | "deno"
export type CredentialSource = "env" | "host-cli"

export type HostCredentials =
  | { ok: true, host: CredentialHost, source: CredentialSource, token: string, accountId?: string, accountTimedOut?: boolean, teamId?: string }
  | { ok: false, host: CredentialHost, missing: readonly string[], fix: string, unknown?: "timeout" }

/** Credential status without the token, safe for `status` and JSON output. */
export type HostCredentialsDescription =
  | { ok: true, host: CredentialHost, source: CredentialSource, accountId?: string, accountTimedOut?: boolean, teamId?: string }
  | { ok: false, host: CredentialHost, missing: readonly string[], fix: string, unknown?: "timeout" }

export interface HostCliRunResult {
  timedOut?: boolean
  exitCode: number | null
  stdout: string
  stderr?: string
}

/** Runs a host CLI with an argument array and no shell, and returns its stdout. */
export type HostCliRun = (command: string, args: readonly string[], options: { cwd?: string, env: NodeJS.ProcessEnv, signal?: AbortSignal }) => Promise<HostCliRunResult>

export interface HostCredentialsContext {
  /** Directory whose activated Wrangler profile is used. Defaults to the process cwd. */
  cwd?: string
  /** Only this object is read. A project `.env` file is never read. */
  env: NodeJS.ProcessEnv
  /** Replaces the host CLI runner, so tests need no real CLI. */
  run?: HostCliRun
}

type EnvCredentials = Omit<Extract<HostCredentials, { ok: true }>, "ok" | "host" | "source">

const missingFixes: Record<CredentialHost, { missing: readonly string[], fix: string }> = {
  cloudflare: { missing: ["CLOUDFLARE_API_TOKEN"], fix: "Install Wrangler in the project and run `npx wrangler login`, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID." },
  vercel: { missing: ["VERCEL_TOKEN"], fix: "Set VERCEL_TOKEN to a token from https://vercel.com/account/tokens. Set VERCEL_TEAM_ID for a team." },
  netlify: { missing: ["NETLIFY_AUTH_TOKEN"], fix: "Set NETLIFY_AUTH_TOKEN to a token from https://app.netlify.com/user/applications#personal-access-tokens." },
  deno: { missing: ["DENO_DEPLOY_TOKEN"], fix: "Set DENO_DEPLOY_TOKEN to a token from your Deno Deploy account settings." },
}

const HOST_CLI_TIMEOUT_MS = 30_000
const hostCliTimedOut = Symbol("host-cli-timed-out")
const wranglerTimedOutFix = `Wrangler did not answer in ${HOST_CLI_TIMEOUT_MS / 1000} seconds, so its login was not read. Run the command again, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.`

/** Reads host credentials from environment variables only. Returns undefined when the token is not set. */
export function readHostCredentialsFromEnv(host: CredentialHost, env: Record<string, string | undefined>): EnvCredentials | undefined {
  switch (host) {
    case "cloudflare": {
      const token = trimmed(env.CLOUDFLARE_API_TOKEN)
      const accountId = trimmed(env.CLOUDFLARE_ACCOUNT_ID)
      return token ? { token, ...(accountId && { accountId }) } : undefined
    }
    case "vercel": {
      const token = trimmed(env.VERCEL_TOKEN)
      const teamId = trimmed(env.VERCEL_TEAM_ID) ?? trimmed(env.VERCEL_ORG_ID)
      return token ? { token, ...(teamId && { teamId }) } : undefined
    }
    case "netlify": {
      const token = trimmed(env.NETLIFY_AUTH_TOKEN)
      return token ? { token } : undefined
    }
    case "deno": {
      const token = trimmed(env.DENO_DEPLOY_TOKEN)
      return token ? { token } : undefined
    }
  }
}

/**
 * Finds credentials for a host: environment variables first, then the host CLI login.
 * It never writes credentials and never reads another tool's auth files.
 */
export async function resolveHostCredentials(host: CredentialHost, context: HostCredentialsContext): Promise<HostCredentials> {
  const fromEnv = readHostCredentialsFromEnv(host, context.env)
  if (fromEnv) return { ok: true, host, source: "env", ...fromEnv }
  if (host === "cloudflare") {
    const token = await readWranglerToken(context)
    if (token === hostCliTimedOut) return { ok: false, host, missing: [], fix: wranglerTimedOutFix, unknown: "timeout" }
    if (token) {
      const accountId = trimmed(context.env.CLOUDFLARE_ACCOUNT_ID) ?? await readWranglerAccountId(context)
      if (accountId === hostCliTimedOut) return { ok: true, host, source: "host-cli", token, accountTimedOut: true }
      return { ok: true, host, source: "host-cli", token, ...(accountId && { accountId }) }
    }
  }
  return { ok: false, host, ...missingFixes[host] }
}

/** Same as resolveHostCredentials but never returns the token: for status and JSON output. */
export async function describeHostCredentials(host: CredentialHost, context: HostCredentialsContext): Promise<HostCredentialsDescription> {
  const credentials = await resolveHostCredentials(host, context)
  if (!credentials.ok) return credentials
  const { token: _token, ...description } = credentials
  return description
}

async function readWranglerToken(context: HostCredentialsContext): Promise<string | typeof hostCliTimedOut | undefined> {
  const value = await runJson(context, "wrangler", ["auth", "token", "--json"])
  if (value === hostCliTimedOut) return value
  if (!isRecord(value) || (value.type !== "oauth" && value.type !== "api_token")) return
  return typeof value.token === "string" ? trimmed(value.token) : undefined
}

async function readWranglerAccountId(context: HostCredentialsContext): Promise<string | typeof hostCliTimedOut | undefined> {
  const value = await runJson(context, "wrangler", ["whoami", "--json"])
  if (value === hostCliTimedOut) return value
  if (!isRecord(value) || value.loggedIn !== true || !Array.isArray(value.accounts) || value.accounts.length !== 1) return
  const [account] = value.accounts
  return isRecord(account) && typeof account.id === "string" ? trimmed(account.id) : undefined
}

async function runJson(context: HostCredentialsContext, command: string, args: readonly string[]): Promise<unknown> {
  const run = context.run ?? runHostCli
  let result: HostCliRunResult
  let cwd: string | undefined
  try {
    const local = command === "wrangler" ? localWrangler(context.cwd) : undefined
    cwd = await mkdtemp(join(context.cwd ?? process.cwd(), ".vitehub-wrangler-auth-"))
    await writeFile(join(cwd, ".env"), "")
    await writeFile(join(cwd, "wrangler.json"), "{}")
    const isolatedArgs = [...args, "--env-file", ".env", "--config", "wrangler.json"]
    result = await run(local ? process.execPath : command, local ? [local, ...isolatedArgs] : isolatedArgs, { cwd, env: context.env })
  }
  catch {
    return
  }
  finally {
    if (cwd) await rm(cwd, { force: true, recursive: true })
  }
  if (result.timedOut) return hostCliTimedOut
  if (result.exitCode !== 0) return
  try {
    return JSON.parse(result.stdout)
  }
  catch {
    return
  }
}

function localWrangler(cwd: string | undefined): string | undefined {
  if (!cwd) return
  const require = createRequire(join(resolve(cwd), "package.json"))
  let directory = resolve(cwd)
  while (true) {
    try {
      const manifest = require.resolve(join(directory, "node_modules", "wrangler", "package.json"))
      const pkg: unknown = JSON.parse(readFileSync(manifest, "utf8"))
      if (!isRecord(pkg)) return
      const bin = typeof pkg.bin === "string" ? pkg.bin : isRecord(pkg.bin) ? pkg.bin.wrangler : undefined
      return typeof bin === "string" ? resolve(dirname(manifest), bin) : undefined
    }
    catch {
      // Wrangler is absent or unreadable at this directory; walk up to the parent.
    }
    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

/** The default host CLI runner. stdin is closed so a CLI cannot wait for a prompt. */
export const runHostCli: HostCliRun = (command, args, options) => new Promise((resolve, reject) => {
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    shell: process.platform === "win32" && command !== process.execPath,
    stdio: ["ignore", "pipe", "ignore"],
    ...(options.signal ? { signal: options.signal } : {}),
  })
  let timedOut = false
  const deadline = setTimeout(() => {
    timedOut = child.kill()
  }, HOST_CLI_TIMEOUT_MS)
  child.once("exit", () => clearTimeout(deadline))
  const chunks: Buffer[] = []
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
  child.on("error", reject)
  child.on("close", (exitCode) => {
    clearTimeout(deadline)
    resolve({ exitCode, stdout: Buffer.concat(chunks).toString("utf8"), ...(timedOut && { timedOut }) })
  })
})

function trimmed(value: string | undefined): string | undefined {
  const result = value?.trim()
  return result ? result : undefined
}
