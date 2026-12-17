import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"
import { collectViteHubCliContribution } from "@vite-hub/internal/cli"

import { createRateLimitCliContributor, runRateLimitCli } from "../src/cli.ts"
import { checkRateLimit, peekRateLimit } from "../src/index.ts"
import { setRateLimitRuntimeConfig } from "../src/runtime.ts"
import { hubRateLimit } from "../src/vite.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

const rootDir = "/app"

const resetAt = new Date("2026-05-22T09:01:00.000Z")

function stream() {
  let value = ""
  return {
    output: () => value,
    write(chunk: string | Uint8Array) {
      value += String(chunk)
      return true
    },
  }
}

function context() {
  const stdout = stream()
  const stderr = stream()
  return { context: { cwd: rootDir, env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" } as NodeJS.ProcessEnv, rootDir, stderr, stdout }, stderr, stdout }
}

function devServer(result: unknown, init: { status?: number } = {}) {
  return vi.fn(async (url: string | URL | Request, _request?: RequestInit) => {
    const status = init.status ?? 200
    if (status < 400) return operationRpcResponse(url, { ok: true, output: result }, { status })
    const error = (result as { error: { code?: string, message: string } }).error
    return operationRpcResponse(url, { failure: { code: error.code ?? "RATE_LIMIT_FAILED", why: error.message, status }, ok: false })
  })
}

function sentCall(fetch: ReturnType<typeof devServer>) {
  const [url, request] = fetch.mock.calls[0]!
  return { body: operationRpcRequest(url, request?.body), headers: new Headers(request?.headers), method: request?.method }
}

const known = {
  counters: [{ limit: 5, remaining: 3, resetAt, used: 2, window: "1m", windowMs: 60_000 }],
  key: "192.0.2.1",
  name: "login",
  driver: "memory",
  scope: "process",
  status: "known",
}

const cloudflareReason = "The Cloudflare Rate Limiting binding of the cloudflare-binding driver exposes only limit(), which consumes a token. It cannot read or reset a counter. It checks a local cached count and shares updates asynchronously within each location, so calls can pass the limit. Remove rateLimit.driver to count in the durable-object driver, which can."

describe("Rate Limit review regressions", () => {
  it.each(["2147483648", "4294967296"])("rejects timeout %s before the call", async timeout => {
    const output = context()
    const fetch = vi.fn()
    await expect(runRateLimitCli(["peek", "login", "key", "--timeout", timeout, "--json"], output.context, { fetch })).resolves.toBe(1)
    expect(JSON.parse(output.stdout.output()).error.message).toContain("at most 2147483647")
    expect(output.stderr.output()).toBe("")
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([{ flags: [] }, { flags: ["--json"] }])("reports malformed counters with flags %j", async ({ flags }) => {
    const output = context()
    await expect(runRateLimitCli(["peek", "login", "key", ...flags], output.context, { fetch: devServer({ ...known, counters: [{}] }) })).resolves.toBe(1)
    expect(output.stdout.output() + output.stderr.output()).toContain("invalid result")
  })

  it.each(["-1", "--json"])("accepts dash-prefixed key %s after --", async (key) => {
    const output = context()
    const fetch = devServer({ ...known, key })
    await expect(runRateLimitCli(["peek", "login", "--json", "--", key], output.context, { fetch })).resolves.toBe(0)
    expect(sentCall(fetch).body).toEqual({ input: { key, name: "login" }, operation: "rate-limit.peek" })
  })

  it.each([false, true])("redacts credentials in argument failures with JSON %s", async json => {
    for (const argument of ["--token=sk_live_secret", "--api-key=hidden-key", "token=hidden-token", "Bearer hidden-bearer", "http://user:hidden-password@host"]) {
      const output = context()
      const fetch = vi.fn()
      await expect(runRateLimitCli(["peek", "login", "key", argument, ...(json ? ["--json"] : [])], output.context, { fetch })).resolves.toBe(1)
      const diagnostic = output.stdout.output() + output.stderr.output()
      expect(diagnostic).not.toContain("sk_live_secret")
      expect(diagnostic).not.toContain("hidden-")
      expect(diagnostic).toContain("[redacted]")
      if (json) { expect(JSON.parse(output.stdout.output())).toHaveProperty("error.message"); expect(output.stderr.output()).toBe("") }
      else expect(output.stdout.output()).toBe("")
      expect(fetch).not.toHaveBeenCalled()
    }
  })

  it("redacts credentials in unknown command names", async () => {
    const output = context()
    const fetch = vi.fn()
    await expect(runRateLimitCli(["token=hidden-command"], output.context, { fetch })).resolves.toBe(1)
    expect(output.stderr.output()).toContain("token=[redacted]")
    expect(output.stderr.output()).not.toContain("hidden-command")
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([false, true])("redacts provider errors and preserves the error code with JSON %s", async json => {
    const output = context()
    const fetch = devServer({ error: { code: "PROVIDER_OFFLINE", message: "token=hidden-provider" } }, { status: 500 })
    await expect(runRateLimitCli(["peek", "login", "key", ...(json ? ["--json"] : [])], output.context, { fetch })).resolves.toBe(1)
    expect(output.stdout.output() + output.stderr.output()).not.toContain("hidden-provider")
    if (json) expect(JSON.parse(output.stdout.output())).toEqual({ error: { code: "PROVIDER_OFFLINE", message: "token=[redacted]" } })
    else expect(output.stderr.output()).toBe("token=[redacted]\n")
  })

  it("applies the request timeout", async () => {
    const output = context()
    const fetch = vi.fn((_url: string | URL | Request, request?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      request?.signal?.addEventListener("abort", () => reject(request.signal?.reason), { once: true })
    }))
    await expect(runRateLimitCli(["peek", "login", "key", "--json", "--timeout", "10"], output.context, { fetch })).resolves.toBe(1)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("asks before it resets a counter, and refuses without an answer", async () => {
    const reset = { key: "192.0.2.1", name: "login", driver: "memory", scope: "process", status: "reset" }
    const refused = context()
    const fetch = devServer(reset)
    await expect(runRateLimitCli(["reset", "login", "192.0.2.1"], refused.context, { fetch })).resolves.toBe(1)
    expect(refused.stderr.output()).toContain("was not confirmed")
    expect(refused.stderr.output()).toContain("--yes")
    expect(fetch).not.toHaveBeenCalled()

    const no = context()
    await expect(runRateLimitCli(["reset", "login", "192.0.2.1", "--json"], no.context, { confirm: () => false, fetch })).resolves.toBe(1)
    expect(JSON.parse(no.stdout.output())).toMatchObject({ error: { code: "RATE_LIMIT_NOT_CONFIRMED" } })
    expect(fetch).not.toHaveBeenCalled()

    const question = vi.fn(() => true)
    const yes = context()
    await expect(runRateLimitCli(["reset", "login", "192.0.2.1"], yes.context, { confirm: question, fetch })).resolves.toBe(0)
    expect(question).toHaveBeenCalledWith(expect.stringContaining("login"))
    expect(sentCall(fetch).body.operation).toBe("rate-limit.reset")

    const peek = context()
    await expect(runRateLimitCli(["peek", "login", "192.0.2.1"], peek.context, { confirm: () => { throw new Error("must not ask") }, fetch: devServer(known) })).resolves.toBe(0)
  })

  it("says to start the dev server when none runs", async () => {
    const output = context()
    output.context.env = {}
    const fetch = vi.fn()
    await expect(runRateLimitCli(["peek", "login", "key"], output.context, { fetch })).resolves.toBe(1)
    expect(output.stderr.output()).toContain("No dev server is running for /app.")
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe("vitehub rate-limit", () => {
  it.each([false, true])("forwards a confirmed reset through the Console with --yes: %s", async (yes) => {
    const output = context()
    const fetch = devServer({ key: "192.0.2.1", name: "login", driver: "memory", scope: "process", status: "reset" })
    const consoleRoute = async () => ({ authorization: "Bearer vhk_secret", target: "https://console.example.com/p/a1" })
    const confirm = vi.fn(() => true)

    await expect(runRateLimitCli(["reset", "login", "192.0.2.1", "--url", "https://app.example.com", ...(yes ? ["--yes"] : [])], { ...output.context, consoleRoute }, { confirm, fetch })).resolves.toBe(0)

    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(["https://console.example.com/p/a1/_vitehub/rpc/rate-limit.reset"])
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("x-vitehub-confirmation")).toBe("confirmed")
    expect(confirm).toHaveBeenCalledTimes(yes ? 0 : 1)
  })

  it("sends a call on --url through the Console after vitehub login", async () => {
    const output = context()
    const fetch = devServer(known)
    const consoleRoute = vi.fn(async () => ({ authorization: "Bearer vhk_secret", target: "https://console.example.com/p/a1" }))

    await expect(runRateLimitCli(["peek", "login", "192.0.2.1", "--url", "https://app.example.com"], { ...output.context, consoleRoute }, { fetch })).resolves.toBe(0)

    expect(consoleRoute).toHaveBeenCalledWith("https://app.example.com", expect.any(AbortSignal))
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(["https://console.example.com/p/a1/_vitehub/rpc/rate-limit.peek"])
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer vhk_secret")
  })

  it("prints a live counter with whitespace in its window", async () => {
    setRateLimitRuntimeConfig({ driver: "memory" })
    const request = new Request("https://example.com/login")
    const window = " 1 minute"
    await checkRateLimit(request, "spaced-window", { key: "user", limit: 1, window })
    const counter = await peekRateLimit("spaced-window", "user")
    const output = context()

    await expect(runRateLimitCli(["peek", "spaced-window", "user", "--json"], output.context, { fetch: devServer(counter) })).resolves.toBe(0)
    expect(JSON.parse(output.stdout.output())).toMatchObject({ counters: [{ used: 1, window, windowMs: 60_000 }] })
  })

  it("prints the counter of one key as a table and as JSON", async () => {
    const human = context()
    const fetch = devServer(known)

    await expect(runRateLimitCli(["peek", "login", "192.0.2.1", "--url", "http://127.0.0.1:4321"], human.context, { fetch })).resolves.toBe(0)

    expect(human.stdout.output()).toBe([
      "Rate Limit login, key 192.0.2.1",
      "Driver: memory",
      "Scope: process. The counter exists only in this server process.",
      "LIMIT  WINDOW  USED  REMAINING  RESETS AT",
      "5      1m      2     3          2026-05-22T09:01:00.000Z",
      "",
    ].join("\n"))
    expect(String(fetch.mock.calls[0]?.[0])).toBe("http://127.0.0.1:4321/_vitehub/rpc/rate-limit.peek")
    const sent = sentCall(fetch)
    expect(sent).toMatchObject({ body: { input: { key: "192.0.2.1", name: "login" }, operation: "rate-limit.peek" }, method: "POST" })
    expect(sent.headers.get("x-vitehub-console")).toBe("1")

    const json = context()
    await expect(runRateLimitCli(["peek", "login", "192.0.2.1", "--json"], json.context, { fetch: devServer(known) })).resolves.toBe(0)
    expect(JSON.parse(json.stdout.output())).toEqual(JSON.parse(JSON.stringify(known)))
  })

  it("prints the latest supported reset date as text and JSON", async () => {
    const resetAt = new Date(8_640_000_000_000_000)
    const counter = { ...known, counters: [{ ...known.counters[0], resetAt }] }
    const fetch = devServer(counter)
    const text = context()
    const json = context()
    const iso = "+275760-09-13T00:00:00.000Z"

    await expect(runRateLimitCli(["peek", "login", "192.0.2.1"], text.context, { fetch })).resolves.toBe(0)
    expect(text.stdout.output()).toContain(iso)
    await expect(runRateLimitCli(["peek", "login", "192.0.2.1", "--json"], json.context, { fetch })).resolves.toBe(0)
    expect(JSON.parse(json.stdout.output())).toMatchObject({ counters: [{ resetAt: iso }] })
  })

  it("prints an unused counter and a reset", async () => {
    const unused = context()
    await expect(runRateLimitCli(["peek", "login", "192.0.2.1"], unused.context, {
      fetch: devServer({ key: "192.0.2.1", name: "login", driver: "memory", reason: "No request used this Rate Limit.", status: "unused" }),
    })).resolves.toBe(0)
    expect(unused.stdout.output()).toBe("Rate Limit login, key 192.0.2.1\nDriver: memory\nNo counter: No request used this Rate Limit.\n")

    const reset = context()
    const fetch = devServer({ key: "192.0.2.1", name: "login", driver: "memory", scope: "process", status: "reset" })
    await expect(runRateLimitCli(["reset", "login", "192.0.2.1", "--yes"], reset.context, { fetch })).resolves.toBe(0)
    expect(sentCall(fetch).body).toEqual({ input: { key: "192.0.2.1", name: "login" }, operation: "rate-limit.reset" })
    expect(reset.stdout.output()).toBe([
      "Reset Rate Limit login for key 192.0.2.1.",
      "Driver: memory",
      "Scope: process. The counter exists only in this server process.",
      "",
    ].join("\n"))
  })

  it("says that an ID is unknown when the app manifest does not declare it", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-cli-"))
    try {
      await mkdir(join(root, ".vitehub/rate-limit"), { recursive: true })
      await writeFile(join(root, ".vitehub/rate-limit/manifest.json"), JSON.stringify({ rateLimits: [{ name: "login" }, { name: "og" }], schemaVersion: 2 }))
      const unused = (name: string) => devServer({ key: "a", name, driver: "memory", reason: "No request used this Rate Limit.", status: "unused" })

      const unknown = context()
      await expect(runRateLimitCli(["peek", "nope", "a"], { ...unknown.context, rootDir: root }, { fetch: unused("nope") })).resolves.toBe(1)
      expect(unknown.stderr.output()).toContain("Rate Limit nope is unknown: no `requireRateLimit()` or `checkRateLimit()` call uses this ID. Declared IDs: login, og.")
      expect(unknown.stdout.output()).toBe("")

      const declared = context()
      await expect(runRateLimitCli(["peek", "og", "a"], { ...declared.context, rootDir: root }, { fetch: unused("og") })).resolves.toBe(0)
      expect(declared.stdout.output()).toContain("No counter: No request used this Rate Limit.")

      const remote = context()
      const fetch = unused("checkout")
      await expect(runRateLimitCli(["peek", "checkout", "a", "--url", "https://app.example.com"], { ...remote.context, rootDir: root }, { fetch })).resolves.toBe(0)
      expect(remote.stdout.output()).toContain("No counter: No request used this Rate Limit.")
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("checks the manifest at the Rate Limit project root for a dev target", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-cli-"))
    try {
      const projectRoot = join(root, "limits")
      await mkdir(projectRoot)
      const plugin = hubRateLimit({ driver: "memory", projectRoot })
      await (plugin.configResolved as (config: unknown) => Promise<void>)({
        build: { outDir: "dist" }, command: "serve", plugins: [], resolve: { alias: [] }, root,
      })
      const contribution = await collectViteHubCliContribution([plugin])
      const peek = contribution.namespaces[0]!.features[0]!
      const output = context()
      const fetch = devServer({ key: "a", name: "nope", driver: "memory", reason: "No request used this Rate Limit.", status: "unused" })
      await expect(peek.run(["nope", "a"], { ...output.context, cwd: root, fetch, rootDir: root, spawn: vi.fn() })).resolves.toBe(1)
      expect(output.stderr.output()).toContain("Rate Limit nope is unknown: this app declares no Rate Limit.")
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("exits with 1 when the provider cannot read or reset the counter", async () => {
    const unsupported = { key: "192.0.2.1", name: "login", driver: "cloudflare-binding", reason: cloudflareReason, status: "unsupported" }
    const peek = context()
    await expect(runRateLimitCli(["peek", "login", "192.0.2.1"], peek.context, { fetch: devServer(unsupported) })).resolves.toBe(1)
    expect(peek.stdout.output()).toBe(`Rate Limit login, key 192.0.2.1\nDriver: cloudflare-binding\nCounter unknown: ${cloudflareReason}\n`)

    const reset = context()
    await expect(runRateLimitCli(["reset", "login", "192.0.2.1", "-y"], reset.context, { fetch: devServer(unsupported) })).resolves.toBe(1)
    expect(reset.stdout.output()).toBe(`Rate Limit login, key 192.0.2.1\nDriver: cloudflare-binding\nNot reset: ${cloudflareReason}\n`)

    const json = context()
    await expect(runRateLimitCli(["reset", "login", "192.0.2.1", "--json", "--yes"], json.context, { fetch: devServer(unsupported) })).resolves.toBe(1)
    expect(JSON.parse(json.stdout.output())).toEqual(unsupported)
  })

  it("reports runtime errors on stderr, or as JSON with --json", async () => {
    const failure = { error: { message: "[vitehub] Rate Limit key must be a non-empty string." } }
    const human = context()
    await expect(runRateLimitCli(["peek", "login", "x"], human.context, { fetch: devServer(failure, { status: 500 }) })).resolves.toBe(1)
    expect(human.stdout.output()).toBe("")
    expect(human.stderr.output()).toBe("[vitehub] Rate Limit key must be a non-empty string.\n")

    const json = context()
    await expect(runRateLimitCli(["peek", "login", "x", "--json"], json.context, { fetch: devServer(failure, { status: 500 }) })).resolves.toBe(1)
    expect(JSON.parse(json.stdout.output())).toEqual({ error: { code: "RATE_LIMIT_FAILED", message: failure.error.message } })
  })

  it("validates arguments before it calls the server", async () => {
    const fetch = vi.fn()
    const missingId = context()
    await expect(runRateLimitCli(["peek"], missingId.context, { fetch })).resolves.toBe(1)
    expect(missingId.stderr.output()).toContain("Missing Rate Limit ID.")
    expect(missingId.stderr.output()).toContain("Usage: vitehub rate-limit peek <id> <key> [--json] [--url <url>]")
    const missingKey = context()
    await expect(runRateLimitCli(["reset", "login"], missingKey.context, { fetch })).resolves.toBe(1)
    expect(missingKey.stderr.output()).toContain("Missing Rate Limit key.")
    const extra = context()
    await expect(runRateLimitCli(["peek", "login", "a", "b"], extra.context, { fetch })).resolves.toBe(1)
    expect(extra.stderr.output()).toContain("Unexpected argument: b.")
    const unknown = context()
    await expect(runRateLimitCli(["peek", "login", "a", "--limit", "2"], unknown.context, { fetch })).resolves.toBe(1)
    expect(unknown.stderr.output()).toContain("Unknown option: --limit.")
    const command = context()
    await expect(runRateLimitCli(["consume", "login", "a"], command.context, { fetch })).resolves.toBe(1)
    expect(command.stderr.output()).toBe("Unknown rate-limit command: consume\nCommands: peek, reset\n")
    const help = context()
    await expect(runRateLimitCli(["reset", "--help"], help.context, { fetch })).resolves.toBe(0)
    expect(help.stdout.output()).toContain("Usage: vitehub rate-limit reset <id> <key>")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("contributes one feature per command", () => {
    const [namespace] = createRateLimitCliContributor().namespaces
    expect(namespace?.name).toBe("rate-limit")
    expect(namespace?.features.map(feature => feature.name)).toEqual(["peek", "reset"])
  })
})
