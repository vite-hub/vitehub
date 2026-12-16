import { mkdtemp, rm } from "node:fs/promises"

import { tmpdir } from "node:os"

import { join } from "node:path"

import { afterEach, expect, it } from "vitest"

import { installChannelsConsoleHost } from "../src/channels-console-host.ts"

import { agentHttpError, toHttpErrorResponse } from "../src/http-error.ts"

import { runConversationsExportCli } from "../src/internal/conversations-cli.ts"

import { agentChannelOperations } from "../src/operations.ts"

import { createOperationRegistry } from "@vite-hub/internal/operations"

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { force: true, recursive: true })
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.agent.channels-console"))
})

it("prints the fix of a bad conversations export command", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "vitehub-conversations-fix-"))
  directories.push(cwd)
  const stderr: string[] = []
  const code = await runConversationsExportCli(["support", "telegram", "t", "--media"], {
    cwd,
    env: {},
    rootDir: cwd,
    stderr: { write: chunk => stderr.push(String(chunk)) },
    stdout: { write: () => true },
  })
  expect(code).toBe(1)
  expect(stderr.join("")).toContain("--media needs --output")
  expect(stderr.join("")).toContain("Fix: Pass the Agent, the Channel, and the thread")
})

it("answers a Channel operation failure with its code, status, and fix", async () => {
  const registry = createOperationRegistry([{ operations: agentChannelOperations }])
  const call = async (name: string, input: object) => await registry.call(name, input, { app: { access: { mode: "open", sections: "all" }, env: {}, user: null }, caller: "http" })
  await expect(call("channels.list", {})).resolves.toMatchObject({ failure: { code: "AGENT_CHANNELS_HOST_UNAVAILABLE", fix: expect.stringContaining("VITEHUB_AGENT_STATE_URL"), status: 503 }, ok: false })
  installChannelsConsoleHost({ agents: {}, handlers: {}, options: () => ({}) })
  await expect(call("channels.threads", { agent: "ghost", channel: "telegram" })).resolves.toMatchObject({ failure: { code: "AGENT_CHANNELS_NOT_FOUND", fix: expect.stringContaining("vitehub channels list"), status: 404 }, ok: false })
})

it("keeps the status and message of an Agent HTTP error and gives it a fix", async () => {
  const error = agentHttpError(413, "Agent request body exceeds the configured byte limit.")
  expect(error).toMatchObject({ code: "AGENT_R0891", fix: expect.stringContaining("HTTP status"), status: 413 })
  const response = toHttpErrorResponse(error)!
  expect(response.status).toBe(413)
  expect(await response.json()).toEqual({ error: "Agent request body exceeds the configured byte limit." })
})
