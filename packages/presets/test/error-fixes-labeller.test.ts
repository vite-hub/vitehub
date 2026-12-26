import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { defineAgent } from "@vite-hub/agent"
import { expect, it } from "vitest"

import { presetsErrorDiagnostics } from "../src/error-diagnostics.ts"
import { cleanupLabeller, labeller } from "../src/labeller.ts"
import { labellerErrorDiagnostics } from "../src/labeller-error-diagnostics.ts"
import { expectDiagnosticFixes } from "./support/diagnostics.ts"

const codes = [
  "PRESETS_LABELLER_ACTIONS_INVALID",
  "PRESETS_LABELLER_ACTION_FLAG_INVALID",
  "PRESETS_LABELLER_ACTION_INVALID",
  "PRESETS_LABELLER_ACTION_LABEL_UNDECLARED",
  "PRESETS_LABELLER_BODY_LIMIT_INVALID",
  "PRESETS_LABELLER_CLEANUP_AGENT_INVALID",
  "PRESETS_LABELLER_CLEANUP_INVALID",
  "PRESETS_LABELLER_CLEANUP_LABEL_NAME_INVALID",
  "PRESETS_LABELLER_CLEANUP_LABEL_UNDECLARED",
  "PRESETS_LABELLER_CLEANUP_OLDER_THAN_INVALID",
  "PRESETS_LABELLER_LABELS_INVALID",
  "PRESETS_LABELLER_LABEL_COUNT_INVALID",
  "PRESETS_LABELLER_LABEL_NAME_INVALID",
  "PRESETS_LABELLER_LABEL_SETTINGS_INVALID",
  "PRESETS_LABELLER_MIN_CONFIDENCE_INVALID",
  "PRESETS_LABELLER_OPTION_NOT_BOOLEAN",
  "PRESETS_LABELLER_PATTERN_INVALID",
  "PRESETS_LABELLER_REGEX_ESCAPE_INVALID",
  "PRESETS_LABELLER_REGEX_FLAGS_INVALID",
  "PRESETS_LABELLER_REGEX_INVALID",
  "PRESETS_LABELLER_REGEX_SYNTAX_UNSUPPORTED",
  "PRESETS_LABELLER_RULES_INVALID",
  "PRESETS_LABELLER_RULE_HEADER_INVALID",
  "PRESETS_LABELLER_RULE_INVALID",
  "PRESETS_LABELLER_RULE_LABEL_MISSING",
  "PRESETS_LABELLER_RULE_LABEL_UNDECLARED",
  "PRESETS_LABELLER_RULE_NESTING_TOO_DEEP",
] as const

function inbox(options: Record<string, unknown>) {
  return defineAgent({ extends: labeller, options: { labels: { Receipts: { description: "Purchases" } }, ...options } })
}

it("gives each Labeller code a fix and its own docs page", () => {
  expectDiagnosticFixes(codes)
})

it("reports a Labeller without labels with a code and a fix", () => {
  expect(() => inbox({ labels: {} })).toThrow(expect.objectContaining({
    code: "PRESETS_LABELLER_LABEL_COUNT_INVALID",
    fix: expect.stringContaining("labels option"),
    message: "[vitehub] Labeller labels must contain between 1 and 254 labels.",
  }))
})

it("reports a rule with an undeclared label with a code and a fix", () => {
  expect(() => inbox({ rules: { receipts: { subject: "invoice", label: "Missing" } } })).toThrow(expect.objectContaining({
    code: "PRESETS_LABELLER_RULE_LABEL_UNDECLARED",
    fix: expect.stringContaining("Labeller labels option"),
  }))
})

it("reports a regex pattern with repetition with a code and a fix", () => {
  expect(() => inbox({ rules: { receipts: { body: "/a+/", label: "Receipts" } } })).toThrow(expect.objectContaining({
    code: "PRESETS_LABELLER_REGEX_SYNTAX_UNSUPPORTED",
    fix: expect.stringContaining("regex pattern"),
  }))
})

it("reports cleanupLabeller() on another Agent with a code and a fix", async () => {
  await expect(cleanupLabeller(defineAgent({ driver: { run: () => "ok" } }) as never)).rejects.toMatchObject({
    code: "PRESETS_LABELLER_CLEANUP_AGENT_INVALID",
    fix: expect.stringContaining("extends: labeller"),
  })
})

it("keeps labellerErrorDiagnostics in parity with presetsErrorDiagnostics and isolated from other preset diagnostics", () => {
  for (const code of codes) {
    const params = { key: "dryRun", label: "Receipts", max: 100, name: "receipts" }
    const labellerError = (labellerErrorDiagnostics[code] as (input: typeof params) => Error & { code: string, docs?: string, fix?: string })(params)
    const presetsError = (presetsErrorDiagnostics[code] as (input: typeof params) => Error & { code: string, docs?: string, fix?: string })(params)
    expect(labellerError.code).toBe(presetsError.code)
    expect(labellerError.message).toBe(presetsError.message)
    expect(labellerError.fix).toBe(presetsError.fix)
    expect(labellerError.docs).toBe(presetsError.docs)
    expect(labellerErrorDiagnostics.is(labellerError)).toBe(true)
    expect(presetsErrorDiagnostics.is(labellerError)).toBe(true)
    expect(presetsErrorDiagnostics[code].is(labellerError)).toBe(true)
  }

  const builtLabeller = readFileSync(fileURLToPath(new URL("../dist/labeller.js", import.meta.url)), "utf8")
  expect(builtLabeller).not.toContain("PRESETS_BABYSITTER_")
  expect(builtLabeller).not.toContain('"./error-diagnostics-')
  const chunkMatch = /"\.\/(labeller-error-diagnostics-[^"]+\.js)"/.exec(builtLabeller)
  expect(chunkMatch).not.toBeNull()
  const builtChunk = readFileSync(fileURLToPath(new URL(`../dist/${chunkMatch![1]}`, import.meta.url)), "utf8")
  expect(builtChunk).toContain("PRESETS_LABELLER_LABEL_COUNT_INVALID")
  expect(builtChunk).not.toContain("PRESETS_BABYSITTER_")
})
