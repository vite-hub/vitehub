import { expect, it } from "vitest"

import { connectionsErrorDiagnostics } from "../src/error-diagnostics.ts"
import { createCliHarness } from "./support/http.ts"

const codes = [
  "CONNECTIONS_CLI_ARGUMENTS_INVALID",
  "CONNECTIONS_CLI_CALLBACK_FAILED",
  "CONNECTIONS_CLI_CREDENTIAL_FILE_INVALID",
  "CONNECTIONS_CLI_REQUEST_FAILED",
  "CONNECTIONS_CLI_SERVER_UNREACHABLE",
  "CONNECTIONS_CLI_TRANSPORT_INSECURE",
] as const

it.each(codes)("gives %s a fix and its own docs page", (code) => {
  const error = connectionsErrorDiagnostics[code]({ problem: "p" })
  expect(error.fix).toMatch(/\S/)
  expect(error.docs).toBe(`https://vitehub.dev/docs/connections/diagnostics/${code.toLowerCase()}`)
})

it.each(["database", "rotation"] as const)("shows how to configure a custom store for %s", (missing) => {
  const error = connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing })
  expect(error.fix).toContain("setConnectionsRuntimeConfig({ definitions, store })")
})

it("prints the fix of an unknown option and of a server that does not answer", async () => {
  const unknown = createCliHarness({ openBrowser: false, url: "" })
  expect(await unknown.run("list", ["--nope"])).toBe(1)
  expect(unknown.output.stderr).toContain("Unknown option: --nope.")
  expect(unknown.output.stderr).toContain("Fix: Run `vitehub connections --help`")
  const offline = createCliHarness({
    fetch: (async () => { throw new TypeError("fetch failed") }) as typeof fetch,
    openBrowser: false,
    timeout: 1,
    url: "http://localhost:9",
  })
  expect(await offline.run("list")).toBe(1)
  expect(offline.output.stderr).toContain("Fix: Start the dev server of the app (`nuxt dev` or `vite dev`)")
})
