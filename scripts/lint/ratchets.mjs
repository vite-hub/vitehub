import { readFileSync } from "node:fs"
import { join, relative } from "node:path"

import { definePlugin, defineRule } from "vite-plus/lint/plugins"

import { normalizePath, readBaseline, repoRoot } from "./comments.mjs"

export const ratchetBaselineDir = join(import.meta.dirname, "ratchet-baseline")
export const ratchetRules = ["max-file-lines", "max-vi-mocks", "no-local-guards", "no-realm-probes"]
const maxFileLines = 1000

const baselines = Object.fromEntries(ratchetRules.map(rule => [
  rule,
  process.env.VITEHUB_RATCHET_BASELINE === "off" ? {} : readBaseline(join(ratchetBaselineDir, rule)),
]))

const importRecord = "Import isRecord from \"@vite-hub/internal/object\"."
const guardFixes = {
  isObject: importRecord,
  isPlainObject: "Import isPlainObject from \"@vite-hub/internal/object\".",
  isPlainRecord: "Import isPlainRecord from \"@vite-hub/internal/object\".",
  isRecord: importRecord,
  readString: "Narrow the value with isRecord from \"@vite-hub/internal/object\" and check the field with typeof at the call site.",
}

function lineCount(text) {
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
}

export function fileLineCount(file) {
  return lineCount(readFileSync(join(repoRoot, file), "utf8"))
}

export function lineCeiling(lines) {
  return Math.ceil(lines / 100) * 100
}

const testFolder = /\/(?:test|tests|__tests__)\//
const fixtureFolder = /\/(?:fixtures|__fixtures__)\//
const testName = /\.(?:test|spec|bench)\.[cm]?[jt]sx?$/

function packageFile(context) {
  const file = normalizePath(relative(repoRoot, context.filename))
  return /^packages\/[^/]+\//.test(file) && !fixtureFolder.test(file) ? file : undefined
}

function sourceFile(context) {
  const file = packageFile(context)
  if (!file || !/^packages\/[^/]+\/src\//.test(file) || testFolder.test(file) || testName.test(file)) return undefined
  return file
}

function testFile(context) {
  const file = packageFile(context)
  return file && (testFolder.test(file) || testName.test(file)) ? file : undefined
}

function countRule(rule, { files = sourceFile, isExempt = () => false, collect }) {
  return {
    create(context) {
      const file = files(context)
      if (!file || isExempt(file)) return {}
      const found = []
      return {
        ...collect(found),
        "Program:exit"() {
          const allowed = baselines[rule][file] ?? 0
          if (found.length <= allowed) return
          for (const { node, messageId, data } of found) {
            context.report(allowed
              ? { node, messageId: "ratchet", data: { ...data, count: String(found.length), allowed: String(allowed) } }
              : { node, messageId, data })
          }
        },
      }
    },
  }
}

const maxFileLinesRule = defineRule({
  meta: {
    messages: {
      tooLong: "This file has {{lines}} lines, and the limit is {{allowed}}. Move a group of functions into a new module.",
    },
  },
  create(context) {
    const file = sourceFile(context)
    if (!file) return {}
    return {
      Program() {
        const lines = file.endsWith(".vue") ? fileLineCount(file) : lineCount(context.sourceCode.text)
        const allowed = baselines["max-file-lines"][file] ?? maxFileLines
        if (lines <= allowed) return
        context.report({ loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } }, messageId: "tooLong", data: { lines: String(lines), allowed: String(allowed) } })
      },
    }
  },
})

const noLocalGuards = defineRule({
  meta: {
    messages: {
      local: "Delete this local {{name}}. {{fix}}",
      ratchet: "This file defines {{count}} local guards, and scripts/lint/ratchet-baseline allows {{allowed}}. Delete this local {{name}}. {{fix}}",
    },
  },
  ...countRule("no-local-guards", {
    isExempt: file => file === "packages/internal/src/object.ts",
    collect(found) {
      const add = (id) => {
        if (id?.type === "Identifier" && Object.hasOwn(guardFixes, id.name)) {
          found.push({ node: id, messageId: "local", data: { name: id.name, fix: guardFixes[id.name] } })
        }
      }
      return {
        FunctionDeclaration: node => add(node.id),
        VariableDeclarator: node => add(node.id),
      }
    },
  }),
})

function isName(node, name) {
  return node?.type === "Identifier" && node.name === name
}

function memberName(node) {
  if (!node.computed && node.property.type === "Identifier") return node.property.name
  if (node.computed && node.property.type === "Literal") return node.property.value
}

function isStaticMember(node, object, property) {
  return node?.type === "MemberExpression" && memberName(node) === property
    && (typeof object === "string" ? isName(node.object, object) : object(node.object))
}

function definesKey(node) {
  const parent = node.parent
  return parent?.key === node && parent.computed && parent.parent?.type !== "ObjectPattern"
    && ["MethodDefinition", "Property", "PropertyDefinition", "TSMethodSignature", "TSPropertySignature"].includes(parent.type)
}

const noRealmProbes = defineRule({
  meta: {
    messages: {
      probe: "Do not probe the {{probe}} here. Use instanceof, or a recognizer in packages/runtime/src, such as isRuntimeResponse from \"@vite-hub/runtime/internal/runtime-type\". Add the recognizer to packages/runtime/src when none fits.",
      ratchet: "This file has {{count}} realm probes, and scripts/lint/ratchet-baseline allows {{allowed}}. Use instanceof, or a recognizer in packages/runtime/src, such as isRuntimeResponse from \"@vite-hub/runtime/internal/runtime-type\".",
    },
  },
  ...countRule("no-realm-probes", {
    isExempt: file => file.startsWith("packages/runtime/src/"),
    collect(found) {
      return {
        MemberExpression(node) {
          if (["call", "apply"].includes(memberName(node))
            && isStaticMember(node.object, object => isStaticMember(object, "Object", "prototype"), "toString")) {
            found.push({ node, messageId: "probe", data: { probe: "Object.prototype.toString tag" } })
          }
          if (isStaticMember(node, "Symbol", "toStringTag") && !definesKey(node)) {
            found.push({ node, messageId: "probe", data: { probe: "Symbol.toStringTag" } })
          }
        },
      }
    },
  }),
})

const mockFix = "Use a real implementation, pass a fake as an argument, or use a test helper. If a mock is truly necessary, run node scripts/lint/update-baseline.mjs --allow-raise and get the reviewer to agree."

const maxViMocks = defineRule({
  meta: {
    messages: {
      mock: `Do not add vi.mock or vitest.mock to this test file. ${mockFix}`,
      ratchet: `This test file has {{count}} Vitest module mock calls, and scripts/lint/ratchet-baseline allows {{allowed}}. ${mockFix}`,
    },
  },
  ...countRule("max-vi-mocks", {
    files: testFile,
    collect(found) {
      return {
        CallExpression(node) {
          if (isStaticMember(node.callee, "vi", "mock") || isStaticMember(node.callee, "vitest", "mock")) {
            found.push({ node, messageId: "mock" })
          }
        },
      }
    },
  }),
})

export default definePlugin({
  meta: { name: "vitehub-ratchet" },
  rules: {
    "max-file-lines": maxFileLinesRule,
    "max-vi-mocks": maxViMocks,
    "no-local-guards": noLocalGuards,
    "no-realm-probes": noRealmProbes,
  },
})
