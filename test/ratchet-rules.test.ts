import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { RuleTester } from "vite-plus/lint/plugins-dev"
import { describe, expect, it, vi } from "vitest"

import plugin from "../scripts/lint/ratchets.mjs"

const { longFile, ceiling, guardFile, guards, mockFile, mocks } = vi.hoisted(() => ({
  longFile: "packages/example/src/long.ts",
  ceiling: 1100,
  guardFile: "packages/example/src/guards.ts",
  guards: 2,
  mockFile: "packages/example/test/mocks.test.ts",
  mocks: 2,
}))

vi.mock(import("../scripts/lint/comments.mjs"), async (importOriginal) => {
  const { basename } = await import("node:path")
  return {
    ...await importOriginal(),
    readBaseline: (dir: string) => {
      switch (basename(dir)) {
        case "max-file-lines": return { [longFile]: ceiling }
        case "max-vi-mocks": return { [mockFile]: mocks }
        case "no-local-guards": return { [guardFile]: guards }
        default: return {}
      }
    },
  }
})

RuleTester.describe = describe
RuleTester.it = it

const repoRoot = resolve(import.meta.dirname, "..")
const source = resolve(repoRoot, "packages/example/src/index.ts")
const windowsSource = resolve(repoRoot, "packages\\example\\src\\index.ts")
const tests = resolve(repoRoot, "packages/example/test/index.test.ts")
const sourceTest = resolve(repoRoot, "packages/example/src/index.test.ts")
const script = resolve(repoRoot, "scripts/example.mjs")
const lines = (count: number) => Array.from({ length: count }, (_, index) => `const value${index} = 1\n`).join("")
const baselinedLong = resolve(repoRoot, longFile)
const baselinedGuards = resolve(repoRoot, guardFile)
const baselinedMocks = resolve(repoRoot, mockFile)
const viMocks = (count: number) => Array.from({ length: count }, (_, index) => `vi.mock("./module${index}")`).join("\n")
const vitestMock = `import { vitest } from "vitest"
vitest.mock("./other-module")`
const guardDefinitions = (count: number) => Array.from({ length: count }, (_, index) => `function scope${index}() { function isRecord() {} }`).join("\n")

new RuleTester().run("vitehub-ratchet/max-file-lines", plugin.rules["max-file-lines"], {
  valid: [
    { filename: source, code: lines(1000) },
    { filename: tests, code: lines(1001) },
    { filename: sourceTest, code: lines(1001) },
    { filename: script, code: lines(1001) },
    { filename: baselinedLong, code: lines(ceiling) },
  ],
  invalid: [
    { filename: source, code: lines(1001), errors: [{ messageId: "tooLong" }] },
    { filename: windowsSource, code: lines(1001), errors: [{ messageId: "tooLong" }] },
    { filename: baselinedLong, code: lines(ceiling + 1), errors: [{ messageId: "tooLong" }] },
  ],
})

it("checks the full Vue component, including lines outside its script", async () => {
  const dir = mkdtempSync(join(repoRoot, "packages/kv/src/ratchet-test-"))
  try {
    const vp = fileURLToPath(new URL("./bin/vp", import.meta.resolve("vite-plus/package.json")))
    const atLimit = join(dir, "at-limit.vue")
    const overLimit = join(dir, "over-limit.vue")
    const component = (rows: number) => `<script setup>\nconst title = "Ratchet"\n</script>\n<template>\n<h1>{{ title }}</h1>\n${"<div />\n".repeat(rows)}</template>\n`
    writeFileSync(atLimit, component(994))
    writeFileSync(overLimit, component(995))

    const output = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [vp, "check", "--no-fmt", atLimit, overLimit], { cwd: repoRoot }, (error, stdout, stderr) => {
        if (error?.code === 1) resolve(stdout + stderr)
        else reject(error ?? new Error(`Expected vp check to fail:\n${stdout}${stderr}`))
      })
    })
    expect(output).toContain("vitehub-ratchet(max-file-lines)")
    expect(output).toContain("This file has 1001 lines, and the limit is 1000.")
    expect(output).toContain("over-limit.vue")
    expect(output).not.toContain("at-limit.vue")
  }
  finally {
    rmSync(dir, { recursive: true })
  }
}, 15_000)

new RuleTester().run("vitehub-ratchet/no-local-guards", plugin.rules["no-local-guards"], {
  valid: [
    { filename: source, code: "import { isRecord } from \"@vite-hub/internal/object\"\nexport const ok = isRecord({})" },
    { filename: source, code: "const record = { isRecord: true }\nfunction isRecordOrFunction() {}" },
    { filename: tests, code: "function isRecord() {}" },
    { filename: resolve(repoRoot, "packages/internal/src/object.ts"), code: "export function isRecord() {}\nexport function isPlainRecord() {}" },
    { filename: baselinedGuards, code: guardDefinitions(guards) },
  ],
  invalid: [
    { filename: source, code: "function isRecord(value: unknown) { return typeof value === \"object\" }", errors: [{ messageId: "local", data: { name: "isRecord", fix: "Import isRecord from \"@vite-hub/internal/object\"." } }] },
    { filename: source, code: "const isObject = (value: unknown) => typeof value === \"object\"", errors: [{ messageId: "local", data: { name: "isObject", fix: "Import isRecord from \"@vite-hub/internal/object\"." } }] },
    { filename: source, code: "export function isPlainObject() {}", errors: [{ messageId: "local", data: { name: "isPlainObject", fix: "Import isPlainObject from \"@vite-hub/internal/object\"." } }] },
    { filename: source, code: "function isPlainRecord() {}", errors: [{ messageId: "local", data: { name: "isPlainRecord", fix: "Import isPlainRecord from \"@vite-hub/internal/object\"." } }] },
    { filename: windowsSource, code: "function readString() {}", errors: [{ messageId: "local", data: { name: "readString", fix: "Narrow the value with isRecord from \"@vite-hub/internal/object\" and check the field with typeof at the call site." } }] },
    { filename: baselinedGuards, code: guardDefinitions(guards + 1), errors: Array.from({ length: guards + 1 }, () => ({ messageId: "ratchet" })) },
  ],
})

new RuleTester().run("vitehub-ratchet/no-realm-probes", plugin.rules["no-realm-probes"], {
  valid: [
    { filename: source, code: "class Tag { get [Symbol.toStringTag]() { return \"Tag\" } }" },
    { filename: source, code: "const tagged = { [Symbol.toStringTag]: \"Tag\" }" },
    { filename: source, code: "const tagged = { [Symbol[\"toStringTag\"]]: \"Tag\" }" },
    { filename: source, code: "const text = Object.prototype.toString[method](value)" },
    { filename: source, code: "const text = String(value)\nconst own = Object.prototype.hasOwnProperty.call(value, \"a\")" },
    { filename: resolve(repoRoot, "packages/runtime/src/response.ts"), code: "Object.prototype.toString.call(value)\nvalue[Symbol.toStringTag]" },
    { filename: tests, code: "Object.prototype.toString.call(value)" },
  ],
  invalid: [
    { filename: source, code: "const tag = Object.prototype.toString.call(value)", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = Object.prototype.toString.apply(value)", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = Object.prototype.toString[\"call\"](value)", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = Object[\"prototype\"][\"toString\"].apply(value)", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = value[Symbol.toStringTag]", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = value[Symbol[\"toStringTag\"]]", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const { [Symbol.toStringTag]: tag } = value", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = Reflect.get(value, Symbol.toStringTag)", errors: [{ messageId: "probe" }] },
    { filename: windowsSource, code: "const tagged = Symbol.toStringTag in value", errors: [{ messageId: "probe" }] },
  ],
})

new RuleTester().run("vitehub-ratchet/max-vi-mocks", plugin.rules["max-vi-mocks"], {
  valid: [
    { filename: tests, code: "vi.fn()\nvi.spyOn(console, \"log\")\nmock(\"./module\")" },
    { filename: source, code: viMocks(1) },
    { filename: resolve(repoRoot, "packages/example/test/fixtures/app/server.ts"), code: viMocks(1) },
    { filename: baselinedMocks, code: viMocks(mocks) },
  ],
  invalid: [
    { filename: tests, code: viMocks(1), errors: [{ messageId: "mock" }] },
    { filename: tests, code: vitestMock, errors: [{ messageId: "mock" }] },
    { filename: sourceTest, code: viMocks(1), errors: [{ messageId: "mock" }] },
    { filename: baselinedMocks, code: `${viMocks(mocks)}\n${vitestMock}`, errors: Array.from({ length: mocks + 1 }, () => ({ messageId: "ratchet", data: { count: String(mocks + 1), allowed: String(mocks) } })) },
  ],
})
