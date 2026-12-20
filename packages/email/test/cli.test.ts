import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import { createEmailCliContributor, runEmailOutboxCli, runEmailPreviewCli } from "../src/cli.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { abortableFetch } from "./support/drivers.ts"
import { tempDir, writeFiles } from "./support/env.ts"

import type { EmailOutboxMessage } from "../src/runtime/console.ts"

const rootDir = "/app"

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

function context(root = rootDir) {
  const stdout = stream()
  const stderr = stream()
  return { context: { cwd: root, env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" } as NodeJS.ProcessEnv, rootDir: root, stderr, stdout }, stderr, stdout }
}

function devServer(result: unknown, init: { status?: number } = {}) {
  return vi.fn(async (url: string | URL | Request, _request?: RequestInit) => {
    const status = init.status ?? 200
    if (status < 400) return operationRpcResponse(url, { ok: true, output: result }, { status })
    const error = (result as { error: { code?: string, message: string } }).error
    return operationRpcResponse(url, { failure: { code: error.code ?? "EMAIL_FAILED", why: error.message, status }, ok: false })
  })
}

function sentCall(fetch: ReturnType<typeof devServer>) {
  const [url, request] = fetch.mock.calls[0]!
  return { body: operationRpcRequest(url, request?.body), headers: new Headers(request?.headers), method: request?.method }
}

const captured: EmailOutboxMessage = {
  attachments: [{ contentType: "application/pdf", filename: "invoice.pdf", size: 2048 }],
  capturedAt: "2026-09-29T10:00:00.000Z",
  delivery: { status: "captured" },
  from: "hello@example.com",
  headers: { "List-Unsubscribe": "<https://example.com/u?token=[redacted]>", "X-Api-Key": "[redacted]" },
  html: "<p>Your invoice.</p>",
  id: "outbox-2",
  provider: "resend",
  subject: "Invoice",
  text: "Your invoice.",
  to: ["ada@example.com"],
}

const listResult = {
  limit: 50,
  messages: [
    { attachments: 1, capturedAt: "2026-09-29T10:00:00.000Z", delivery: { status: "captured" }, from: "hello@example.com", id: "outbox-2", provider: "resend", subject: "Invoice", to: ["ada@example.com"] },
    { attachments: 0, capturedAt: "2026-09-29T09:00:00.000Z", delivery: { id: "re_1", status: "sent" }, from: "hello@example.com", id: "outbox-1", provider: "resend", subject: "Welcome", to: ["grace@example.com"] },
  ],
}

describe("Email outbox clear confirmation", () => {
  it.each([{ target: [] }, { target: ["--url", "https://app.example/base/"] }])("refuses an unconfirmed clear: $target", async ({ target }) => {
    const output = context()
    const fetch = devServer({ cleared: 2 })
    await expect(runEmailOutboxCli(["clear", ...target], output.context, { fetch })).resolves.toBe(1)
    expect(output.stderr.output()).toContain("was not confirmed")
    expect(output.stderr.output()).toContain("--yes")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("reports a declined confirmation as JSON without sending a request", async () => {
    const output = context()
    const fetch = devServer({ cleared: 2 })
    await expect(runEmailOutboxCli(["clear", "--json"], output.context, { confirm: () => false, fetch })).resolves.toBe(1)
    expect(JSON.parse(output.stdout.output())).toMatchObject({ error: { code: "EMAIL_NOT_CONFIRMED" } })
    expect(output.stderr.output()).toBe("")
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(["/app", "https://app.example/base/"])("asks about clearing the outbox at %s, then sends confirmation", async target => {
    const output = context()
    const fetch = devServer({ cleared: 2 })
    const confirm = vi.fn(async (_question: string) => true)
    const args = target === "/app" ? ["clear"] : ["clear", "--url", target]
    await expect(runEmailOutboxCli(args, output.context, { confirm, fetch })).resolves.toBe(0)
    expect(confirm).toHaveBeenCalledOnce()
    expect(confirm.mock.calls[0]?.[0]).toEqual(expect.stringContaining("every captured message"))
    expect(confirm.mock.calls[0]?.[0]).toEqual(expect.stringContaining(target))
    expect(sentCall(fetch).headers.get("x-vitehub-confirmation")).toBe("confirmed")
    expect(sentCall(fetch).body).toEqual({ input: {}, operation: "email.outbox-clear" })
  })

  it.each(["--yes", "-y"])("clears with %s without prompting", async flag => {
    const output = context()
    const fetch = devServer({ cleared: 2 })
    const confirm = vi.fn(() => false)
    await expect(runEmailOutboxCli(["clear", flag, "--url", "https://app.example"], output.context, { confirm, fetch })).resolves.toBe(0)
    expect(confirm).not.toHaveBeenCalled()
    expect(sentCall(fetch).headers.get("x-vitehub-confirmation")).toBe("confirmed")
  })

  it("keeps help available without prompting or sending a request", async () => {
    const output = context()
    const fetch = vi.fn()
    const confirm = vi.fn(() => false)
    await expect(runEmailOutboxCli(["clear", "--help"], output.context, { confirm, fetch })).resolves.toBe(0)
    expect(output.stdout.output()).toContain("--yes")
    expect(confirm).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe("Email outbox failure output", () => {
  it.each([["get", "--json"], ["list", "--json", "--html"], ["send", "--json"], ["--json"]])("returns JSON for outbox argument errors: %j", async (...args) => {
    const output = context()
    const fetch = vi.fn()
    await expect(runEmailOutboxCli(args, output.context, { fetch })).resolves.toBe(1)
    expect(JSON.parse(output.stdout.output())).toEqual({ error: { message: expect.any(String) } })
    expect(output.stderr.output()).toBe("")
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([{ flags: [] }, { flags: ["--json"] }])("reports malformed outbox rows with flags %j", async ({ flags }) => {
    const output = context()
    await expect(runEmailOutboxCli(["list", ...flags], output.context, { fetch: devServer({ ...listResult, messages: [{}] }) })).resolves.toBe(1)
    expect(output.stdout.output() + output.stderr.output()).toContain("invalid result")
  })

  it("prints a JSON error without stderr diagnostics", async () => {
    const output = context()
    await expect(runEmailOutboxCli(["list", "--json"], output.context, { fetch: vi.fn(async () => { throw new Error("offline") }) })).resolves.toBe(1)
    expect(JSON.parse(output.stdout.output())).toHaveProperty("error.message")
    expect(output.stderr.output()).toBe("")
  })

  it("applies the request timeout", async () => {
    const output = context()
    const fetch = abortableFetch()
    await expect(runEmailOutboxCli(["list", "--json", "--timeout", "10"], output.context, { fetch })).resolves.toBe(1)
    expect(JSON.parse(output.stdout.output())).toHaveProperty("error.message")
    expect(fetch).toHaveBeenCalledOnce()
  })
})

describe("vitehub email outbox", () => {
  it("sends a call on --url through the Console after vitehub login", async () => {
    const output = context()
    const fetch = devServer(listResult)
    const consoleRoute = vi.fn(async () => ({ authorization: "Bearer vhk_secret", target: "https://console.example.com/p/a1" }))

    await expect(runEmailOutboxCli(["list", "--url", "https://app.example.com"], { ...output.context, consoleRoute }, { fetch })).resolves.toBe(0)

    expect(consoleRoute).toHaveBeenCalledWith("https://app.example.com", expect.any(AbortSignal))
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(["https://console.example.com/p/a1/_vitehub/rpc/email.outbox-list"])
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer vhk_secret")
  })

  it("lists captured messages as a table and as JSON", async () => {
    const human = context()
    const fetch = devServer(listResult)
    await expect(runEmailOutboxCli(["list", "--url", "http://127.0.0.1:4321"], human.context, { fetch })).resolves.toBe(0)

    expect(human.stdout.output()).toBe([
      "ID        CAPTURED                  PROVIDER  DELIVERY   TO                 SUBJECT",
      "outbox-2  2026-09-29T10:00:00.000Z  resend    captured   ada@example.com    Invoice",
      "outbox-1  2026-09-29T09:00:00.000Z  resend    sent re_1  grace@example.com  Welcome",
      "2 messages (limit 50).",
      "",
    ].join("\n"))
    expect(String(fetch.mock.calls[0]?.[0])).toBe("http://127.0.0.1:4321/_vitehub/rpc/email.outbox-list")
    const sent = sentCall(fetch)
    expect(sent).toMatchObject({ body: { input: {}, operation: "email.outbox-list" }, method: "POST" })
    expect(sent.headers.get("x-vitehub-console")).toBe("1")

    const json = context()
    await expect(runEmailOutboxCli(["list", "--json"], json.context, { fetch: devServer(listResult) })).resolves.toBe(0)
    expect(JSON.parse(json.stdout.output())).toEqual(listResult)

    const empty = context()
    await expect(runEmailOutboxCli(["list"], empty.context, { fetch: devServer({ limit: null, messages: [] }) })).resolves.toBe(0)
    expect(empty.stdout.output()).toBe("No captured messages.\n")
  })

  it("shows one message as a summary, HTML, text, or JSON", async () => {
    const human = context()
    const fetch = devServer({ message: captured })
    await expect(runEmailOutboxCli(["get", "outbox-2"], human.context, { fetch })).resolves.toBe(0)
    expect(sentCall(fetch).body).toEqual({ input: { id: "outbox-2" }, operation: "email.outbox-show" })
    expect(human.stdout.output()).toBe([
      "Message: outbox-2",
      "Captured: 2026-09-29T10:00:00.000Z",
      "Provider: resend",
      "Delivery: captured",
      "From: hello@example.com",
      "To: ada@example.com",
      "Subject: Invoice",
      "Headers:",
      "  List-Unsubscribe: <https://example.com/u?token=[redacted]>",
      "  X-Api-Key: [redacted]",
      "Attachments:",
      "  invoice.pdf (application/pdf, 2048 bytes)",
      "HTML: 20 characters. Use --html to print it.",
      "",
      "Your invoice.",
      "",
    ].join("\n"))

    const html = context()
    await expect(runEmailOutboxCli(["get", "outbox-2", "--html"], html.context, { fetch: devServer({ message: captured }) })).resolves.toBe(0)
    expect(html.stdout.output()).toBe("<p>Your invoice.</p>\n")

    const text = context()
    await expect(runEmailOutboxCli(["get", "--text", "outbox-2"], text.context, { fetch: devServer({ message: captured }) })).resolves.toBe(0)
    expect(text.stdout.output()).toBe("Your invoice.\n")

    const json = context()
    await expect(runEmailOutboxCli(["get", "outbox-2", "--json"], json.context, { fetch: devServer({ message: captured }) })).resolves.toBe(0)
    expect(JSON.parse(json.stdout.output())).toEqual(captured)

    const dashed = context()
    const dashedFetch = devServer({ message: { ...captured, id: "-outbox-3" } })
    await expect(runEmailOutboxCli(["get", "--text", "--", "-outbox-3"], dashed.context, { fetch: dashedFetch })).resolves.toBe(0)
    expect(sentCall(dashedFetch).body).toEqual({ input: { id: "-outbox-3" }, operation: "email.outbox-show" })
  })

  it("shows the failed delivery reason", async () => {
    const failed = context()
    const message = { ...captured, delivery: { error: { code: "AUTH", message: "Invalid key." }, status: "failed" } }
    await expect(runEmailOutboxCli(["get", "outbox-2"], failed.context, { fetch: devServer({ message }) })).resolves.toBe(0)
    expect(failed.stdout.output()).toContain("Delivery: failed AUTH: Invalid key.\n")
  })

  it("clears the outbox", async () => {
    const human = context()
    const fetch = devServer({ cleared: 2 })
    await expect(runEmailOutboxCli(["clear", "--yes"], human.context, { fetch })).resolves.toBe(0)
    expect(sentCall(fetch).body).toEqual({ input: {}, operation: "email.outbox-clear" })
    expect(human.stdout.output()).toBe("Removed 2 messages from the outbox.\n")

    const json = context()
    await expect(runEmailOutboxCli(["clear", "--json", "--yes"], json.context, { fetch: devServer({ cleared: 1 }) })).resolves.toBe(0)
    expect(JSON.parse(json.stdout.output())).toEqual({ cleared: 1 })
  })

  it("prints runtime failures as text or JSON", async () => {
    const error = { error: { code: "EMAIL_OUTBOX_MESSAGE_NOT_FOUND", message: "Outbox message was not found." } }
    const human = context()
    await expect(runEmailOutboxCli(["get", "outbox-9"], human.context, { fetch: devServer(error, { status: 404 }) })).resolves.toBe(1)
    expect(human.stderr.output()).toBe("Outbox message was not found.\n")

    const json = context()
    await expect(runEmailOutboxCli(["get", "outbox-9", "--json"], json.context, { fetch: devServer(error, { status: 404 }) })).resolves.toBe(1)
    expect(JSON.parse(json.stdout.output())).toEqual(error)

    const disabled = context()
    const disabledError = { error: { code: "EMAIL_OUTBOX_DISABLED", message: "The Email development outbox is disabled." } }
    await expect(runEmailOutboxCli(["list", "--json"], disabled.context, { fetch: devServer(disabledError, { status: 409 }) })).resolves.toBe(1)
    expect(JSON.parse(disabled.stdout.output())).toEqual(disabledError)
  })

  it("says to start the dev server when none runs", async () => {
    const output = context()
    output.context.env = {}
    const fetch = vi.fn()
    await expect(runEmailOutboxCli(["list"], output.context, { fetch })).resolves.toBe(1)
    expect(output.stderr.output()).toContain("No dev server is running for /app.")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("validates arguments before it calls the server", async () => {
    const fetch = vi.fn()
    const missingId = context()
    await expect(runEmailOutboxCli(["get"], missingId.context, { fetch })).resolves.toBe(1)
    expect(missingId.stderr.output()).toContain("Missing outbox message id.")
    const formats = context()
    await expect(runEmailOutboxCli(["get", "outbox-1", "--html", "--text"], formats.context, { fetch })).resolves.toBe(1)
    expect(formats.stderr.output()).toContain("Use only one of --html, --text, and --json.")
    const unknown = context()
    await expect(runEmailOutboxCli(["list", "--html"], unknown.context, { fetch })).resolves.toBe(1)
    expect(unknown.stderr.output()).toContain("Unknown option: --html.")
    const command = context()
    await expect(runEmailOutboxCli(["send"], command.context, { fetch })).resolves.toBe(1)
    expect(command.stderr.output()).toContain("Unknown outbox command: send")
    const none = context()
    await expect(runEmailOutboxCli([], none.context, { fetch })).resolves.toBe(1)
    expect(none.stderr.output()).toContain("Usage: vitehub email outbox <list|get|clear>")
    const help = context()
    await expect(runEmailOutboxCli(["get", "--help"], help.context, { fetch })).resolves.toBe(0)
    expect(help.stdout.output()).toContain("Usage: vitehub email outbox get <id> [--html|--text|--json] [--url <url>]")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("contributes the outbox and preview features", () => {
    const [namespace] = createEmailCliContributor().namespaces
    expect(namespace?.name).toBe("email")
    expect(namespace?.features.map(feature => feature.name)).toEqual(["outbox", "preview"])
  })
})

async function templateProject(): Promise<string> {
  const root = await tempDir("vitehub-email-cli-")
  await writeFiles(root, {
    "server/emails/billing/receipt.md": "Receipt {{ data.id }}\n",
    "server/emails/welcome.md": "# Hello {{ data.name }}\n\nWelcome to **ViteHub**.\n",
  })
  return root
}

describe("vitehub email preview", () => {
  it("renders a template with inline JSON data", async () => {
    const root = await templateProject()
    const human = context(root)
    await expect(runEmailPreviewCli(["welcome", "--data", "{\"name\":\"Ada\"}"], human.context)).resolves.toBe(0)
    expect(human.stdout.output()).toBe([
      "Template: welcome",
      "File: server/emails/welcome.md",
      "",
      "Text:",
      "# Hello Ada\n\nWelcome to **ViteHub**.",
      "",
      "HTML:",
      "<h1 id=\"hello-ada\">Hello Ada</h1>\n<p>Welcome to <strong>ViteHub</strong>.</p>",
      "",
    ].join("\n"))

    const html = context(root)
    await expect(runEmailPreviewCli(["welcome", "--html", "--data={\"name\":\"Ada\"}"], html.context)).resolves.toBe(0)
    expect(html.stdout.output()).toBe("<h1 id=\"hello-ada\">Hello Ada</h1>\n<p>Welcome to <strong>ViteHub</strong>.</p>\n")

    const text = context(root)
    await expect(runEmailPreviewCli(["welcome", "--text", "--data", "{\"name\":\"Ada\"}"], text.context)).resolves.toBe(0)
    expect(text.stdout.output()).toBe("# Hello Ada\n\nWelcome to **ViteHub**.\n")
  })

  it("reads data from a file and prints JSON", async () => {
    const root = await templateProject()
    await writeFile(join(root, "receipt.json"), JSON.stringify({ id: "r_42" }))
    const json = context(root)
    await expect(runEmailPreviewCli(["billing/receipt", "--data", "@receipt.json", "--json"], json.context)).resolves.toBe(0)
    expect(JSON.parse(json.stdout.output())).toEqual({
      file: join("server", "emails", "billing", "receipt.md"),
      html: "<p>Receipt r_42</p>",
      template: "billing/receipt",
      text: "Receipt r_42",
    })
  })

  it("uses the template roots of the Vite plugin", async () => {
    const root = await templateProject()
    const other = context("/elsewhere")
    const preview = runEmailPreviewCli(["billing/receipt", "--text", "--data", "{\"id\":\"r_7\"}"], other.context, { templateRoots: () => [join(root, "server", "emails")] })
    await expect(preview).resolves.toBe(0)
    expect(other.stderr.output()).toBe("")
    expect(other.stdout.output()).toBe("Receipt r_7\n")
  })

  it("reports missing templates and invalid data", async () => {
    const root = await templateProject()
    const missing = context(root)
    await expect(runEmailPreviewCli(["goodbye", "--json"], missing.context)).resolves.toBe(1)
    expect(JSON.parse(missing.stdout.output())).toEqual({
      error: {
        code: "EMAIL_TEMPLATE_NOT_FOUND",
        message: "Email template \"goodbye\" was not found in server/emails. Templates: billing/receipt, welcome.",
      },
    })

    const invalid = context(root)
    await expect(runEmailPreviewCli(["welcome", "--data", "{"], invalid.context)).resolves.toBe(1)
    expect(invalid.stderr.output()).toContain("--data must be valid JSON.")

    const array = context(root)
    await expect(runEmailPreviewCli(["welcome", "--data", "[]"], array.context)).resolves.toBe(1)
    expect(array.stderr.output()).toContain("--data must be a JSON object.")

    const file = context(root)
    await expect(runEmailPreviewCli(["welcome", "--data", "@missing.json"], file.context)).resolves.toBe(1)
    expect(file.stderr.output()).toContain("Cannot read --data file \"missing.json\".")

    const usage = context(root)
    await expect(runEmailPreviewCli([], usage.context)).resolves.toBe(1)
    expect(usage.stderr.output()).toContain("Missing template name.")
  })

  it.each(["constructor", "toString"])("treats prototype-named positional template %j as a template name, not a flag", async (name) => {
    const root = await templateProject()
    await writeFile(join(root, "server", "emails", `${name}.md`), `---\nsubject: Proto ${name}\n---\nBody for ${name}\n`)
    const run = context(root)
    await expect(runEmailPreviewCli([name, "--text"], run.context)).resolves.toBe(0)
    expect(run.stderr.output()).toBe("")
    expect(run.stdout.output()).toBe(`Body for ${name}\n`)
  })

  it("treats __proto__ as a positional template name rather than a format flag", async () => {
    const root = await templateProject()
    const run = context(root)
    await expect(runEmailPreviewCli(["__proto__", "--json"], run.context)).resolves.toBe(1)
    expect(JSON.parse(run.stdout.output())).toMatchObject({ error: { code: "EMAIL_TEMPLATE_NOT_FOUND" } })
  })
})
