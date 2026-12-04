import { expect, it } from "vitest"

import { isAgentTypeDiagnostic } from "../src/agent-diagnostics.ts"
import { budget, createPapercutIndex, papercuts, posthogPapercuts } from "../src/capabilities/index.ts"

import { posthog } from "../src/observability/posthog.ts"

it("reports papercuts() without a backend with a code and a fix", () => {
  const error = (() => {
    try { papercuts({} as never) }
    catch (caught) { return caught }
  })()
  expect(error).toMatchObject({
    code: "AGENT_PAPERCUTS_BACKEND_MISSING",
    message: "[vitehub] papercuts() requires a report callback or backend.",
    fix: expect.stringContaining("posthogPapercuts({ apiKey })"),
  })
  // An option error keeps the input-error status that the TypeError had.
  expect(isAgentTypeDiagnostic(error)).toBe(true)
})

it("reports posthogPapercuts() without an apiKey with a code and a fix", () => {
  expect(() => posthogPapercuts({} as never)).toThrow(expect.objectContaining({
    code: "AGENT_POSTHOG_PAPERCUTS_API_KEY_MISSING",
    fix: expect.stringContaining("posthogPapercuts({ apiKey })"),
  }))
})

it("reports a budget() without limits with a code and a fix", () => {
  expect(() => budget({})).toThrow(expect.objectContaining({
    code: "AGENT_BUDGET_LIMIT_MISSING",
    fix: expect.stringContaining("budget({ usd"),
  }))
})

it("reports a bad createPapercutIndex() similarity and a bad posthog() host with codes and fixes", () => {
  expect(() => createPapercutIndex({ similarity: 2 })).toThrow(expect.objectContaining({
    code: "AGENT_PAPERCUT_INDEX_SIMILARITY_INVALID",
    fix: expect.stringContaining("createPapercutIndex({ similarity })"),
  }))
  expect(() => posthog({ apiKey: "phc_test", host: "ftp://posthog.example" })).toThrow(expect.objectContaining({
    code: "AGENT_POSTHOG_HOST_INVALID",
    fix: expect.stringContaining("posthog({ host })"),
  }))
})

