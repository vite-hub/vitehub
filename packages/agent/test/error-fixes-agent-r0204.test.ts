import { expect, it } from "vitest"

import { createTranscription } from "../src/capabilities/transcription.ts"

import { elevenLabsScribe } from "../src/capabilities/transcription-elevenlabs.ts"

import { webSearch } from "../src/capabilities/web-search/index.ts"

import { workspaceShell } from "../src/capabilities/workspace-shell.ts"

it("reports an unknown webSearch() mode with a code and a fix", () => {
  expect(() => webSearch({ mode: "browser" } as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0271",
    fix: expect.stringContaining("webSearch({ mode })"),
  }))
})

it("reports workspaceShell() commands without write mode with a code and a fix", () => {
  expect(() => workspaceShell({ commands: ["pnpm"] })).toThrow(expect.objectContaining({
    code: "AGENT_R0297",
    fix: expect.stringContaining("workspaceShell({ mode: \"write\" })"),
  }))
})

it("reports elevenLabsScribe() without an API key with a code and a fix", () => {
  expect(() => elevenLabsScribe({ webhookId: "hook" } as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0245",
    fix: expect.stringContaining("elevenLabsScribe({ apiKey })"),
  }))
})

it("reports a transcription driver without receive() with a code and a fix", () => {
  expect(() => createTranscription({ driver: { name: "fixture", submit: async () => ({ id: "job" }) } as never })).toThrow(expect.objectContaining({
    code: "AGENT_R0260",
    fix: expect.stringContaining("receive()"),
  }))
})
