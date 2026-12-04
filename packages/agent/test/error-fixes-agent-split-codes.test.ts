import { expect, it } from "vitest"

import { agentDiagnostics, isAgentTypeDiagnostic } from "../src/agent-diagnostics.ts"

import { enqueueChannelTask } from "../src/channel-tasks.ts"

import { channelAdapter, gmail, gmailClient } from "../src/channels.ts"

it("keeps the message of the call site", () => {
  expect(agentDiagnostics.AGENT_FORGE_WEBHOOK_SECRET_MISSING({ kind: "gitlab" }).message).toBe("[vitehub] gitlab() requires webhookSecret or GITLAB_WEBHOOK_SECRET.")
  expect(agentDiagnostics.AGENT_INVOCATIONS_JOURNAL_MISSING({ location: "/j.db" }).message).toBe("No Agent Invocation journal exists at /j.db.")
  expect(agentDiagnostics.AGENT_INVOCATIONS_COMPACT_FILE_REQUIRED({}).message).toContain("An in-memory database has no file to compact.")
})

it("puts the fix on a bad channelAdapter() message option", () => {
  expect(() => channelAdapter("raw", { message: "text" as never })).toThrow(expect.objectContaining({
    code: "AGENT_CHANNEL_MESSAGE_INVALID",
    fix: expect.stringContaining("channelAdapter(kind, { message })"),
  }))
})

it("puts the fix on a bad gmail() option and keeps its input-error status", () => {
  let caught: unknown
  try { gmail({ bodyLimit: 0 }) }
  catch (error) { caught = error }
  expect(caught).toMatchObject({ code: "AGENT_GMAIL_OPTIONS_INVALID", message: "[vitehub] gmail() bodyLimit must be a positive integer.", fix: expect.stringContaining("gmail()") })
  expect(isAgentTypeDiagnostic(caught)).toBe(true)
})

it("puts the fix on a Gmail helper that gets another Channel", async () => {
  await expect(gmailClient(channelAdapter("raw"))).rejects.toMatchObject({
    code: "AGENT_GMAIL_CHANNEL_EXPECTED",
    fix: expect.stringContaining("gmail()"),
  })
})

it("returns the Agent code with its fix as the cause of a rejected Channel task", async () => {
  const [error] = await enqueueChannelTask("airtable", "sync", { prompt: "p" }, { delayMs: 1, notBefore: 1 })
  expect(error).toMatchObject({
    code: "CHANNEL_TASK_REJECTED",
    why: "enqueueChannelTask() takes notBefore or delayMs, not both.",
    cause: { code: "AGENT_CHANNEL_TASK_START_CONFLICT", fix: expect.stringContaining("`notBefore` or `delayMs`") },
  })
})
