import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import process from "node:process"

import { expect } from "vitest"

import type { HostCliRun } from "@vite-hub/internal/host-credentials"
import type { FakeHosts } from "../setup-deploy-helpers.ts"

export const cloudflareEnv = { CLOUDFLARE_ACCOUNT_ID: "acc-1", CLOUDFLARE_API_TOKEN: "cf-token-1" }
export const vercelEnv = { VERCEL_TEAM_ID: "team_1", VERCEL_TOKEN: "vercel-token-1" }
export const netlifyEnv = { NETLIFY_AUTH_TOKEN: "netlify-token-1" }
export const denoEnv = { DENO_DEPLOY_ORG: "acme", DENO_DEPLOY_TOKEN: "deno-token-1" }
export const hostTokens = ["cf-token-1", "vercel-token-1", "netlify-token-1", "deno-token-1"]

export interface HostApiRoute {
  edit?: (text: string) => string
  fixture: string
  status?: number
}

export interface RecordedHostRequest {
  authorization: string | undefined
  body: unknown
  method: string
  url: string
}

export function readHostFixture(name: string): Promise<string> {
  return readFile(join(import.meta.dirname, "../fixtures/host-api", name), "utf8")
}

export function hostApi(routes: Record<string, HostApiRoute>): { fetch: typeof fetch, requests: RecordedHostRequest[] } {
  const requests: RecordedHostRequest[] = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? "GET"
    const headers = new Headers(init?.headers)
    requests.push({
      authorization: headers.get("authorization") ?? undefined,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      method,
      url: url.href,
    })
    const route = routes[`${method} ${url.origin}${url.pathname}`]
    if (!route) throw new Error(`unexpected request ${method} ${url.href}`)
    const text = await readHostFixture(route.fixture)
    return new Response(route.edit ? route.edit(text) : text, {
      headers: { "content-type": "application/json" },
      status: route.status ?? 200,
    })
  }
  return { fetch: fakeFetch, requests }
}

export function wranglerLogin(
  accounts: readonly { id: string, name: string }[],
  options: { checkCommand?: boolean, token?: string } = {},
): { calls: string[], run: HostCliRun } {
  const calls: string[] = []
  const token = options.token ?? "wrangler-login-token"
  const run: HostCliRun = async (command, args) => {
    if (options.checkCommand) {
      if (command === process.execPath) expect(args[0]).toMatch(/[/\\]wrangler[/\\]/u)
      else expect(command).toBe("wrangler")
    }
    const cliArgs = command === process.execPath ? args.slice(1) : args
    calls.push(["wrangler", ...cliArgs].join(" "))
    if (cliArgs.includes("auth")) return { exitCode: 0, stdout: JSON.stringify({ token, type: "oauth" }) }
    if (cliArgs.includes("whoami")) return { exitCode: 0, stdout: JSON.stringify({ accounts, loggedIn: true }) }
    return { exitCode: 1, stdout: "" }
  }
  return { calls, run }
}

function isFakeHosts(target: FakeHosts | NodeJS.ProcessEnv): target is FakeHosts {
  return typeof target.calls === "function"
}

export async function seedHostState(target: FakeHosts | NodeJS.ProcessEnv, state: object): Promise<void> {
  const env = isFakeHosts(target) ? target.env : target
  await writeFile(env.FAKE_HOST_STATE!, JSON.stringify({ deploys: 0, secrets: {}, ...state }))
}
