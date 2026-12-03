import { join, resolve } from "node:path"

import { RuleTester } from "vite-plus/lint/plugins-dev"
import { describe, it } from "vitest"

import { readBaseline } from "../scripts/lint/comments.mjs"
import plugin, { ratchetBaselineDir } from "../scripts/lint/ratchets.mjs"

RuleTester.describe = describe
RuleTester.it = it

const repoRoot = resolve(import.meta.dirname, "..")
const source = resolve(repoRoot, "packages/example/src/index.ts")
const windowsSource = resolve(repoRoot, "packages\\example\\src\\index.ts")
const tests = resolve(repoRoot, "packages/example/test/index.test.ts")
const sourceTest = resolve(repoRoot, "packages/example/src/index.test.ts")
const script = resolve(repoRoot, "scripts/example.mjs")
const lines = (count: number) => Array.from({ length: count }, (_, index) => `const value${index} = 1\n`).join("")
function baselined(rule: string): [string, number] {
  const [entry] = Object.entries(readBaseline(join(ratchetBaselineDir, rule)))
  if (!entry) throw new Error(`scripts/lint/ratchet-baseline/${rule} lists no file`)
  return [resolve(repoRoot, entry[0]), Number(entry[1])]
}
const [baselinedLong, ceiling] = baselined("max-file-lines")
const [baselinedGuards, guards] = baselined("no-local-guards")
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
    { filename: source, code: "const text = String(value)\nconst own = Object.prototype.hasOwnProperty.call(value, \"a\")" },
    { filename: resolve(repoRoot, "packages/runtime/src/response.ts"), code: "Object.prototype.toString.call(value)\nvalue[Symbol.toStringTag]" },
    { filename: tests, code: "Object.prototype.toString.call(value)" },
  ],
  invalid: [
    { filename: source, code: "const tag = Object.prototype.toString.call(value)", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = Object.prototype.toString.apply(value)", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = value[Symbol.toStringTag]", errors: [{ messageId: "probe" }] },
    { filename: source, code: "const tag = Reflect.get(value, Symbol.toStringTag)", errors: [{ messageId: "probe" }] },
    { filename: windowsSource, code: "const tagged = Symbol.toStringTag in value", errors: [{ messageId: "probe" }] },
  ],
})
