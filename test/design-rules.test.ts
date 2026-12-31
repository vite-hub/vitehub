import { existsSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { createSourceFile, getLeadingCommentRanges, getTrailingCommentRanges, ScriptTarget } from "typescript"
import { describe, expect, it } from "vitest"
import { parse } from "vue/compiler-sfc"
import { repoRoot, walkFiles } from "./utils/repo"
import type { Node } from "typescript"

const surfaces = [
  "packages/vite-hub/src/console",
  "packages/docs/runtime",
  "packages/docs/src",
  "packages/ui/src",
  "packages/ui/styles.css",
  "packages/kit/src/styles",
  "docs/app",
  "playground",
]

const boxSurfaces = [...surfaces, "packages/ui/registry", "packages/ui/styles"]

const textSurfaces = [
  ...boxSurfaces,
  "packages/ui/comment-marks.css",
  "packages/internal/src/runtime",
  "packages/channels/src/simulator/page.ts",
  "packages/comments/src",
  "packages/connections/src",
  "packages/vite-hub/src/page",
]

const allowed = [
  "packages/docs/runtime/theme/vitehub.css",
  "packages/vite-hub/src/console/runtime/client/theme.css",
  "packages/kit/src/styles/tokens.css",
  "packages/docs/runtime/app/components/OgImage/",
  "packages/vite-hub/src/console/runtime/components/invocation/internal/brand-icons.ts",
  "packages/vite-hub/src/console/standalone-page.ts",
  "docs/app/data/brand-colors.ts",
  "packages/ui/src/workspace/file-icons.ts",
  "docs/app/examples/",
]

const focusThemes = ["packages/kit/src/styles/"]

const ignoreDirs = new Set([".nuxt", ".output", ".vitehub", ".vitest-tmp", "dist", "node_modules"])
const sourceFile = /\.(vue|ts|css)$/

interface Finding {
  file: string
  line: number
  rule: string
  text: string
}

const rules: Array<{ rule: string, pattern: RegExp }> = [
  { rule: "focus class", pattern: /(?:^|[\s"'`[])(?:[\w-]+:)*(?:focus|focus-visible|focus-within|has-focus-visible|group-focus-visible|peer-focus-visible)(?::[\w[\]&>=-]+)*:(?:outline|ring)(?:-[\w/[\]().-]+)?(?=[\s"'`\]]|$)/ },
  { rule: "focus css", pattern: /:focus(?:-visible|-within)?\b[^{]*\{[^}]*(?:outline|box-shadow)\s*:/ },
  { rule: "color literal", pattern: /(?<![\w&/-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b(?![\w-])|(?:\b|(?<=_))(?:rgb|rgba|hsl|hsla|oklch)\(\s*\d/ },
  { rule: "hand-made tabs", pattern: /role=["']tab(?:list)?["']|role:\s*["']tab(?:list)?["']/ },
]

const motionSurfaces = [
  ...surfaces,
  "packages/ui/comment-marks.css",
  "packages/kit/src",
  "packages/internal/src/runtime",
  "packages/comments/src",
  "packages/vite-hub/src/page",
]

const motionExempt = [
  "packages/ui/src/motion/",
  "packages/ui/src/motion.ts",
]

const ownMotionFigures: Array<{ path: string, reason: string }> = [
  { path: "docs/app/components/landing/CmsScene.vue", reason: "The CMS illustrations use scroll progress to move the foreground and background at different speeds." },
]

const motionProperty = /^(?:transform|translate|scale|rotate|all|(?:min-|max-)?(?:width|height)|inset|top|right|bottom|left|margin(?:-\w+)?|clip-path|grid-template-(?:rows|columns)|flex-basis)$/
const motionDeclaration = /(?:^|[\s;{])(?:transform|translate|scale|rotate|(?:min-|max-)?(?:width|height)|inset|top|right|bottom|left|margin(?:-\w+)?|clip-path)\s*:/

function cssWithoutComments(file: string, text: string): string {
  const blank = (match: string) => match.replace(/[^\r\n]/g, " ")
  let result = text.replace(/\/\*[\s\S]*?\*\//g, blank)
  if (file.endsWith(".vue")) result = result.replace(/<!--[\s\S]*?-->/g, blank).replace(/^\s*\/\/.*$/gm, blank)
  return result
}

function balanced(text: string, open: number): string {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" }
  const close = pairs[text[open]!]!
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if (text[index] === text[open]) depth++
    else if (text[index] === close && --depth === 0) return text.slice(open + 1, index)
  }
  return text.slice(open + 1)
}

function splitList(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < value.length; index++) {
    if (value[index] === "(") depth++
    else if (value[index] === ")") depth--
    else if (value[index] === "," && depth === 0) {
      parts.push(value.slice(start, index))
      start = index + 1
    }
  }
  return [...parts, value.slice(start)].map(part => part.trim()).filter(Boolean)
}

function transitionMoves(value: string): boolean {
  return splitList(value).some((part) => {
    const first = part.split(/\s+/)[0]!
    return motionProperty.test(first) || /^[\d.]+m?s$/.test(first)
  })
}

function keyframesMove(body: string): boolean {
  const declarations = [...body.matchAll(/([\w-]+)\s*:\s*([^;}]+)/g)].map(([, property, value]) => [property!, value!.trim()])
  const spinner = declarations.length > 0 && declarations.every(([property, value]) => property === "rotate" || (property === "transform" && /^rotate\([^)]*\)$/.test(value!)))
  return !spinner && motionDeclaration.test(body)
}

function collectKeyframes(texts: Array<[string, string]>): Map<string, boolean> {
  const keyframes = new Map([["spin", false], ["pulse", false], ["ping", true], ["bounce", true]])
  for (const [file, text] of texts) {
    for (const match of cssWithoutComments(file, text).matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      keyframes.set(match[1]!, keyframesMove(balanced(match.input, match.index + match[0].length - 1)))
    }
  }
  return keyframes
}

const animationKeywords = new Set(["none", "initial", "inherit", "unset", "infinite", "linear", "ease", "ease-in", "ease-out", "ease-in-out", "forwards", "backwards", "both", "alternate", "alternate-reverse", "reverse", "normal", "running", "paused", "step-start", "step-end"])

function animationMoves(value: string, keyframes: Map<string, boolean>): boolean {
  const names = value.split(/[\s,_]+/).filter(token => /^[a-z][\w-]*$/i.test(token) && !animationKeywords.has(token) && !/^(?:cubic-bezier|steps|var)$/.test(token))
  if (!names.length) return false
  const known = names.filter(name => keyframes.has(name))
  return known.length ? known.some(name => keyframes.get(name)) : true
}

function declarations(source: string, property: "transition" | "animation"): Array<{ index: number, text: string, value: string }> {
  const long = property === "transition" ? "-property" : "-name"
  const camel = property === "transition" ? "Property" : "Name"
  const name = `(?<![\\w-])${property}(?:${long}|${camel})?`
  const forms = [
    new RegExp(`${name}\\s*:\\s*(?![\\s"'\`])((?:(?!\\n\\s*[\\w-]+\\s*:)[^;{}"'\`])+)`, "g"),
    new RegExp(`${name}\\s*[:=]\\s*(["'\`])((?:(?!\\1)[^\\\\]|\\\\[\\s\\S])*)\\1`, "g"),
    new RegExp(`${name}\\s*=\\s*(?![\\s"'\`])([^;{}"'\`\\n]+)`, "g"),
    new RegExp(`setProperty\\(\\s*["'\`]${property}(?:${long})?["'\`]\\s*,\\s*["'\`]([^"'\`]*)`, "g"),
  ]
  return forms.flatMap(form => [...source.matchAll(form)].map(match => ({ index: match.index, text: match[0], value: match.at(-1)! })))
}

function selfScheduling(source: string, name: string): boolean {
  const declaration = new RegExp(`(?:function\\s+${name}\\s*\\([^)]*\\)\\s*|\\b${name}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|\\w+)\\s*=>\\s*)\\{`).exec(source)
  if (!declaration) return false
  return new RegExp(`requestAnimationFrame\\(\\s*${name}\\s*\\)`).test(balanced(source, declaration.index + declaration[0].length - 1))
}

function scanMotion(file: string, text: string, keyframes: Map<string, boolean>): Finding[] {
  const source = cssWithoutComments(file, withoutComments(file, text))
  const findings: Finding[] = []
  const add = (index: number, text: string) => findings.push({ file, line: source.slice(0, index).split("\n").length, rule: "hand-written motion", text: text.trim().replace(/\s+/g, " ").slice(0, 80) })

  for (const match of source.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    if (keyframes.get(match[1]!)) add(match.index, match[0])
  }
  for (const { index, text, value } of declarations(source, "animation")) {
    if (animationMoves(value, keyframes)) add(index, text)
  }
  for (const { index, text, value } of declarations(source, "transition")) {
    if (transitionMoves(value)) add(index, text)
  }
  for (const match of source.matchAll(/(?<![\w-])(?:[\w\-[\]&=>.*()@/]+:)*transition-(?:transform|all|\[([^\]\s]+)\])(?![\w-])/g)) {
    if (match[1] === undefined || splitList(match[1].replace(/_/g, " ")).some(property => motionProperty.test(property))) add(match.index, match[0])
  }
  for (const match of source.matchAll(/(["'`])((?:(?!\1)[^\\]|\\[\s\S])*)\1/g)) {
    const plain = /(?<![\w\-:[])(?:[\w\-[\]&=>.*()@/]+:)*transition(?![\w\-:[])/.exec(match[2]!)
    if (plain && /(?<![\w-])(?:[\w\-[\]&=>.*()@/]+:)+-?(?:rotate|translate|scale)-/.test(match[2]!)) add(match.index + 1 + plain.index, plain[0])
  }
  for (const match of source.matchAll(/(?<![\w-])(?:[\w\-[\]&=>.*()@/]+:)*animate-(\[[^\]\s]+\]|\([^)\s]+\)|[a-z][\w-]*)/g)) {
    const name = match[1]!
    if (name === "none" || name === "spin" || name === "pulse") continue
    if (name.startsWith("[") && !animationMoves(name.slice(1, -1), keyframes)) continue
    add(match.index, match[0])
  }
  for (const match of source.matchAll(/(?<![\w-])(?:[\w\-[\]&=>.*()@/]+:)*(?:active|hover|group-hover|group-active|peer-hover|peer-active)(?::[\w\-[\]&=>.*()@/]+)*:-?scale-[\w[\].]+/g)) {
    add(match.index, match[0])
  }
  for (const match of source.matchAll(/:(?:active|hover)\b[^{};]*\{[^}]*?(?<![\w-])(?:transform|scale|translate|rotate)\s*:(?!\s*none\b)[^;}]+/g)) {
    add(match.index, match[0])
  }
  for (const match of source.matchAll(/<(?:Transition|TransitionGroup|transition|transition-group)\b([^>]*)>/g)) {
    if (/(?<![\w-])-?(?:translate|scale|rotate)-|transition-(?:transform|all)\b|move-class/.test(match[1]!)) add(match.index, match[0])
  }
  for (const match of source.matchAll(/\.animate\(/g)) {
    if (/\b(?:transform|translate|scale|rotate|width|height|clipPath|clip-path|inset|left|top)\b/.test(balanced(source, match.index + match[0].length - 1))) add(match.index, match[0])
  }
  const writesStyle = /\.style\.\w+\s*=|\.style\.setProperty\(|\.setAttribute\(\s*["'`](?:transform|d|style|width|height|x|y|cx|cy|r)["'`]/.test(source)
  for (const match of source.matchAll(/requestAnimationFrame\(\s*(\w+)\s*\)/g)) {
    if (writesStyle && selfScheduling(source, match[1]!)) add(match.index, match[0])
  }
  return findings.sort((a, b) => a.line - b.line)
}

function scanMotionSurfaces(): Finding[] {
  const files = new Set<string>()
  for (const surface of motionSurfaces) {
    const root = join(repoRoot, surface)
    for (const file of surface.endsWith(".css") ? [root] : walkFiles(root, { ignoreDirs }).filter(file => sourceFile.test(file))) {
      const path = relative(repoRoot, file)
      if (!path.endsWith(".test.ts") && ![...motionExempt, ...ownMotionFigures.map(figure => figure.path)].some(prefix => path.startsWith(prefix))) files.add(path)
    }
  }
  const texts: Array<[string, string]> = [...files].sort().map(path => [path, readFileSync(join(repoRoot, path), "utf8")])
  const keyframes = collectKeyframes(texts)
  return texts.flatMap(([path, text]) => scanMotion(path, text, keyframes))
}

const strippedSources = new Map<string, string>()

function withoutComments(file: string, text: string): string {
  if (!file.endsWith(".ts")) return text
  const stripped = strippedSources.get(text)
  if (stripped !== undefined) return stripped
  const source = createSourceFile(file, text, ScriptTarget.Latest)
  const ranges = new Map<number, number>()
  function visit(node: Node) {
    for (const range of [...getLeadingCommentRanges(text, node.pos) ?? [], ...getTrailingCommentRanges(text, node.end) ?? []]) {
      ranges.set(range.pos, range.end)
    }
    for (const child of node.getChildren(source)) visit(child)
  }
  visit(source)
  let result = text
  for (const [start, end] of ranges) {
    result = result.slice(0, start) + text.slice(start, end).replace(/[^\r\n]/g, " ") + result.slice(end)
  }
  strippedSources.set(text, result)
  return result
}

function ghostRowActions(file: string, text: string): Finding[] {
  const { descriptor } = parse(text, { filename: file })
  const nodes = (descriptor.template?.ast?.children ?? []).map(node => ({ node, row: false }))
  const findings: Finding[] = []
  for (const { node, row } of nodes) {
    if (!("tag" in node) || node.tag === "nav") continue
    const inRow = row || ["td", "dd", "ConsolePropertyList"].includes(node.tag) || (node.tag === "li" && node.children.length > 1)
    for (const child of node.children) nodes.push({ node: child, row: inRow })
    if (!row || !["Button", "a", "RouterLink"].includes(node.tag)) continue
    if (!node.props.some(prop => prop.name === "data-variant" && "value" in prop && prop.value?.content === "ghost")) continue
    const labelled = node.children.some(child => "tag" in child
      ? child.props.some(prop => prop.name === "data-slot" && "value" in prop && prop.value?.content === "label")
      : child.loc.source.trim() && !child.loc.source.startsWith("<!--"))
    if (labelled) findings.push({ file, line: node.loc.start.line, rule: "ghost row action", text: node.tag })
  }
  return findings.sort((a, b) => a.line - b.line)
}

function scanSource(file: string, text: string): Finding[] {
  const findings: Finding[] = []
  if (file.endsWith(".vue") && text.includes("ghost")) findings.push(...ghostRowActions(file, text))
  const source = withoutComments(file, text)
  for (const { rule, pattern } of rules) {
    const global = new RegExp(pattern.source, `${pattern.flags}g`)
    for (const match of source.matchAll(global)) {
      const line = source.slice(0, match.index).split("\n").length
      findings.push({ file, line, rule, text: match[0].trim().slice(0, 80) })
    }
  }
  return findings
}

function scan(): Finding[] {
  const findings: Finding[] = []
  for (const surface of surfaces) {
    const root = join(repoRoot, surface)
    const files = surface.endsWith(".css") ? [root] : walkFiles(root, { ignoreDirs }).filter(file => sourceFile.test(file))
    for (const file of files) {
      const path = relative(repoRoot, file)
      if (allowed.some(prefix => path.startsWith(prefix)) || path.endsWith(".test.ts")) continue
      const fileFindings = scanSource(path, readFileSync(file, "utf8"))
      findings.push(...(focusThemes.some(prefix => path.startsWith(prefix)) ? fileFindings.filter(finding => !finding.rule.startsWith("focus")) : fileFindings))
    }
  }
  return findings
}

const cornerSizes = new Set([0, 4, 6, 8, 12, 9999])
const ownCorners = [
  { path: "packages/kit/src/styles/", reason: "The kit has its own --ui-radius of 6px, and a style family can change it." },
  { path: "packages/ui/registry/comments/comments.css", reason: "A comment card curves around its round Send button, and it floats on pages that have no ViteHub tokens." },
]

function pixels(amount: string, unit: string): number {
  return Math.abs(Number(amount) * (unit === "rem" ? 16 : 1))
}

function scanCorners(file: string, text: string): Finding[] {
  const source = cssWithoutComments(file, withoutComments(file, text))
  const findings: Finding[] = []
  const add = (index: number, text: string) => findings.push({ file, line: source.slice(0, index).split("\n").length, rule: "corner", text })
  for (const match of source.matchAll(/(?<![\w-])(?:border-(?:[a-z]+-){0,2}radius|borderRadius)\s*:\s*["'`]?([^;}"'`]+)/g)) {
    const value = match[1]!
    const literals = [...value.replace(/(?:calc|var|max|min)\((?:[^()]|\([^()]*\))*\)/g, "").matchAll(/(\d*\.?\d+)(rem|px)\b/g)]
    const fixed = file.startsWith("packages/ui/registry/") && literals.some(([, amount, unit]) => unit === "rem" ? Number(amount) !== 0 : Number(amount) > 3 && Number(amount) !== 9999)
    const offStep = literals.some(([, amount, unit]) => pixels(amount!, unit!) > 3 && !cornerSizes.has(pixels(amount!, unit!)))
    const offToken = [...value.matchAll(/--(vh|ui)-radius\)\s*([*/+-]\s*[\d.]+\w*)([^)]*)/g)]
      .some(([, scope, factor, rest]) => rest!.trim() || !(scope === "vh" ? ["* 0.5", "* 0.75", "* 1.5"] : ["* 1.5", "* 2", "* 3"]).includes(factor!))
    if (fixed || offStep || offToken) add(match.index, match[0].trim())
  }
  for (const match of source.matchAll(/(?<![\w-])rounded-(?:[a-z]{1,2}-)?(?:[2-4]xl|\[(?!inherit\])[^\]\s]+\])/g)) add(match.index, match[0])
  return findings
}

function scanBorders(file: string, text: string): Finding[] {
  const source = cssWithoutComments(file, withoutComments(file, text))
  return [...source.matchAll(/(?<![\w-])(?:border(?:-[a-z-]+)?|--[\w-]*hairline)\s*:[^;}]*color-mix\([^;}]*var\(--(?:ui-|vh-)?border\)\s*\d+%,\s*transparent\)/g)]
    .map(match => ({ file, line: source.slice(0, match.index).split("\n").length, rule: "border strength", text: match[0].trim() }))
}

const spaces = new Set([0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64, 80, 96])

function scanSpacing(file: string, text: string): Finding[] {
  const source = cssWithoutComments(file, withoutComments(file, text))
  const findings: Finding[] = []
  const check = (index: number, text: string, sizes: number[]) => {
    if (sizes.some(size => size <= 96 && !spaces.has(Number(size.toFixed(3))))) findings.push({ file, line: source.slice(0, index).split("\n").length, rule: "spacing", text })
  }
  for (const match of source.matchAll(/(?<![\w-])(?:(?:padding|margin)(?:-[a-z-]+)?|(?:row-|column-)?gap)\s*:\s*([^;{}"'`]+)/g)) {
    const value = match[1]!.replace(/(?:calc|var|min|max|clamp)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, "")
    check(match.index, match[0].trim(), [...value.matchAll(/(\d*\.?\d+)(rem|px)\b/g)].map(([, amount, unit]) => pixels(amount!, unit!)))
  }
  for (const match of source.matchAll(/(?<=[\s"'`:!])-?(?:[pm][xytrblse]?|gap(?:-[xy])?|space-[xy])-(?:\[(\d*\.?\d+)(rem|px)\]|(\d+(?:\.\d+)?))(?=[\s"'`!;]|$)/g)) {
    check(match.index, match[0], [match[3] ? Number(match[3]) * 4 : pixels(match[1]!, match[2]!)])
  }
  return findings
}

const textSizes = new Set([12, 13, 14, 16])

const initialSelectors = new Set([
  ".avatar",
  '&[data-size="sm"] [data-slot="avatar"]',
  '& [data-slot="comment-reply-header"] [data-slot="avatar-stack-item"]',
  ".vitehub-app-crumb .vitehub-app-crumb__logo",
  ".vitehub-account-shell .vitehub-account-shell__logo",
  '[data-slot="avatar"][data-size="xs"]',
  '[data-slot="avatar"][data-size="sm"]',
  ".vitehub-apps__avatar",
  ".vitehub-switcher__rail .vitehub-switcher__team-logo",
])

function scanTextSizes(file: string, text: string): Finding[] {
  const source = cssWithoutComments(file, withoutComments(file, text))
  const sizes = /(?<![\w-])(?:font(?:-size|Size)?\s*:\s*["'`]?(?:[1-9]00\s+)?|font-size=["']|text-\[(?:length:)?)(\d*\.?\d+)(rem|px)?(?![\w.%])/g
  return [...source.matchAll(sizes)].flatMap((match) => {
    const size = pixels(match[1]!, match[2] ?? "px")
    if (size === 0 || size > 16 || textSizes.has(Number(size.toFixed(3)))) return []
    if (size < 12 && file.endsWith("/console-avatar.vue") && /\bsize-[1-6]\s+$/.test(source.slice(0, match.index))) return []
    const block = source.lastIndexOf("{", match.index)
    const selector = source.slice(source.lastIndexOf("}", block) + 1, block).split("{").at(-1)!
    const dimensions = [...source.slice(block, source.indexOf("}", match.index)).matchAll(/\b(?:width|height):\s*([\d.]+)(rem|px)\b/g)]
    const initials = size < 12 && initialSelectors.has(selector.trim()) && dimensions.length > 0 && dimensions.every(dim => pixels(dim[1]!, dim[2]!) <= 24)
    if (initials) return []
    return [{ file, line: source.slice(0, match.index).split("\n").length, rule: "text size", text: match[0] }]
  })
}

function scanIcons(file: string, source: string): Finding[] {
  const patterns = [
    /\brotate-cw\b|\bRotateCw\b|\blucide[-:]settings-2\b|\bSettings2\b|↗/g,
    /\btarget(?:=|:\s*)["']_blank["'](?:(?!<\/(?:a|Button|NuxtLink)>|[{}]\s*,|\n\s*\}).)*?(?:arrow-up-right|ArrowUpRight)/gs,
  ]
  return patterns.flatMap(pattern => [...source.matchAll(pattern)].map(match => ({ file, line: source.slice(0, match.index + match[0].length).split("\n").length, rule: "icon", text: match[0].split("\n").at(-1)!.trim() })))
}

function scanBoxes(scanFile: (file: string, text: string) => Finding[], exempt: string[] = [], roots = boxSurfaces): Finding[] {
  const files = new Set(roots.flatMap((surface) => {
    const root = join(repoRoot, surface)
    return /\.(css|ts)$/.test(surface) ? [root] : walkFiles(root, { ignoreDirs }).filter(file => sourceFile.test(file) || /\.(tsx|svelte)$/.test(file))
  }).map(file => relative(repoRoot, file)))
  return [...files].sort()
    .filter(path => !path.endsWith(".test.ts") && ![...allowed, ...exempt].some(prefix => path.startsWith(prefix)))
    .flatMap(path => scanFile(path, readFileSync(join(repoRoot, path), "utf8")))
}

const drawingsAndDataLines = [
  "docs/app/components/landing/",
  "docs/app/pages/cms.vue",
  "packages/docs/src/navigation.ts",
  "packages/ui/registry/line-chart/",
  "packages/ui/src/motion/",
  "playground/illustrations/",
  "packages/vite-hub/src/console/runtime/components/console-database.vue",
]

function scanIconStrokes(file: string, text: string): Finding[] {
  const source = cssWithoutComments(file, withoutComments(file, text))
  return [...source.matchAll(/(?<![\w[-])(?:stroke-width|strokeWidth)\\?["']?\s*[:=]\s*\{?\\?["']?(\d*\.?\d+)/g)]
    .filter((match) => {
      const stroke = Number(match[1])
      const checkbox = stroke === 3 && source.slice(Math.max(0, match.index - 700), match.index).includes("checkbox")
      return stroke !== 1.5 && stroke <= 3 && !checkbox
    })
    .map(match => ({ file, line: source.slice(0, match.index).split("\n").length, rule: "icon stroke", text: match[0] }))
}

describe("design rules", () => {
  const findings = scan()

  for (const { rule } of rules) {
    it(`no ${rule} outside the theme`, () => {
      const found = findings.filter(finding => finding.rule === rule).map(finding => `${finding.file}:${finding.line} ${finding.text}`)
      expect(found, `${found.length} × ${rule}. See docs/DESIGN.md.\n${found.join("\n")}`).toEqual([])
    })
  }

  it("distinguishes row actions from toolbar and icon buttons", () => {
    const source = `<template>
      <Button data-variant="ghost">Refresh</Button>
      <table><tr><td>
        <Button data-variant="ghost" aria-label="More"><Icon /></Button>
        <Button data-variant="ghost">{{ action.label }}</Button>
      </td></tr></table>
      <ul><li><span>App</span><a data-slot="button" data-variant="ghost"><span data-slot="label">Visit</span></a></li></ul>
    </template>`
    expect(ghostRowActions("example.vue", source).map(finding => finding.line)).toEqual([5, 7])
  })

  it("keeps labelled row actions visible before hover", () => {
    const found = findings.filter(finding => finding.rule === "ghost row action").map(finding => `${finding.file}:${finding.line}`)
    expect(found, "Use outline for labelled row actions. See docs/design/components.md#button.").toEqual([])
  })

  it("uses only the corner sizes of the design system", () => {
    const found = scanBoxes(scanCorners, ownCorners.map(own => own.path)).map(finding => `${finding.file}:${finding.line} ${finding.text}`)
    expect(found, `Use 4, 6, 8, or 12px, and the radius token in packages/ui/registry. See docs/design/tokens.md#radius.\n${found.join("\n")}`).toEqual([])
  })

  it("draws borders only in the strengths of the design system", () => {
    const found = scanBoxes(scanBorders).map(finding => `${finding.file}:${finding.line} ${finding.text}`)
    expect(found, `Use the border token or the muted border token. See docs/design/tokens.md#borders.\n${found.join("\n")}`).toEqual([])
  })

  it("finds corners and borders off the scale", () => {
    const lines = (file: string, text: string) => scanCorners(file, text).map(finding => finding.line)
    expect(lines("example.vue", [
      ".a { border-radius: 0.375rem }",
      ".b { border-radius: 0.4375rem }",
      ".c { border-radius: calc(var(--vh-radius) * 0.75) }",
      ".d { border-radius: calc(var(--vh-radius) * 1.125) }",
      ".e { border-radius: calc(var(--vh-radius) * 0.75 - 0.125rem) }",
      ".f { border-radius: 0 0 var(--ui-radius) var(--ui-radius) }",
      ".g { border-end-end-radius: 10px }",
      "<i class=\"rounded-md rounded-[inherit] rounded-t-lg\" />",
      "<i class=\"rounded-2xl\" />",
      "<i class=\"rounded-[5px]\" />",
    ].join("\n"))).toEqual([2, 4, 5, 7, 9, 10])
    expect(lines("packages/ui/registry/example.css", ".a { border-radius: 0.375rem }\n.b { border-radius: 9999px }\n.c { border-radius: 6px }")).toEqual([1, 3])
    expect(lines("packages/ui/registry/example.tsx", '<div style={{ borderRadius: "12px" }} />')).toEqual([1])
    expect(lines("packages/ui/registry/example.svelte", '<div style="border-radius: 12px"></div>')).toEqual([1])
    expect(scanBorders("example.css", [
      ".a { border-top: 1px solid color-mix(in oklab, var(--vh-border) 60%, transparent) }",
      ".b { border: 1px solid color-mix(in oklab, var(--vh-error) 28%, var(--vh-border)) }",
    ].join("\n")).map(finding => finding.line)).toEqual([1])
  })

  it("uses one icon for one action", () => {
    const found = [...scanBoxes(scanIcons), ...walkFiles(join(repoRoot, "docs/app/examples"), { ignoreDirs }).flatMap(file => scanIcons(relative(repoRoot, file), readFileSync(file, "utf8")))].map(finding => `${finding.file}:${finding.line} ${finding.text}`)
    expect(found, `See the icon table in docs/design/components.md.\n${found.join("\n")}`).toEqual([])
  })

  it("finds a second icon for the same action", () => {
    const flagged = [
      `<Icon name="i-lucide-rotate-cw" />`,
      `icon: "i-lucide-settings-2"`,
      `<a href="/x" target="_blank">\n  Docs <Icon name="i-lucide-arrow-up-right" />\n</a>`,
      `{ to: url, target: "_blank", trailingIcon: "i-lucide-arrow-up-right" }`,
    ]
    for (const source of flagged) expect(scanIcons("a.vue", source), source).toHaveLength(1)
    expect(scanIcons("a.vue", `<a target="_blank">Docs</a><RouterLink to="/x"><Icon name="i-lucide-arrow-up-right" /></RouterLink>`)).toEqual([])
  })

  it("draws every icon with a 1.5px stroke", () => {
    const found = scanBoxes(scanIconStrokes, drawingsAndDataLines).map(finding => `${finding.file}:${finding.line} ${finding.text}`)
    expect(found, `Leave the stroke to the design system, or use 1.5. See docs/design/components.md#icons.\n${found.join("\n")}`).toEqual([])
  })

  it("finds icons with another stroke", () => {
    const flagged = ["svg { stroke-width: 1.75; }", '<Icon stroke-width="2" />', "<Icon strokeWidth={1.75} />", 'h("path", { "stroke-width": "2" })', '"<g stroke-width=\\"2\\">"']
    for (const source of flagged) expect(scanIconStrokes("a.ts", source), source).toHaveLength(1)
    expect(scanIconStrokes("a.ts", 'svg { stroke-width: 1.5; } h("path", { "stroke-width": 1.5 })')).toEqual([])
    expect(scanIconStrokes("a.css", '[data-slot="checkbox-indicator"] > svg { stroke-width: 3; } .other svg { width: 1rem; } .dot { stroke-width: 5; }')).toEqual([])
  })

  it("uses only the spaces of the design system", () => {
    const found = scanBoxes(scanSpacing).map(finding => `${finding.file}:${finding.line} ${finding.text}`)
    expect(found, `Use a step of the spacing scale, or calc() to line up with another part. See docs/design/tokens.md#spacing.\n${found.join("\n")}`).toEqual([])
  })

  it("finds spaces off the scale", () => {
    expect(scanSpacing("example.vue", [
      ".a { padding: 0.5rem 0.75rem }",
      ".b { padding: 0.45rem 0.65rem }",
      ".c { margin-inline: -0.875rem }",
      ".d { padding-left: calc(0.875rem + 0.25rem) }",
      ".e { margin-block: 10rem }",
      ".f { padding: 8px",
      "  14px; }",
      "<i class=\"px-3 -mt-1.5 md:gap-4\" />",
      "<i class=\"md:px-3.5\" />",
      "<i class=\"ps-[1.125rem]\" />",
      "<i class=\"ps-[calc(1rem+0.375rem)]\" />",
    ].join("\n")).map(finding => finding.line)).toEqual([2, 3, 6, 9, 10])
  })

  it("uses only the text sizes of the design system", () => {
    const found = scanBoxes(scanTextSizes, [], textSurfaces).map(finding => `${finding.file}:${finding.line} ${finding.text}`)
    expect(found, `Use 12px, 13px, 14px, or 16px. See docs/design/tokens.md#type.\n${found.join("\n")}`).toEqual([])
  })

  it("keeps avatar overflow counts at 12px regardless of the avatar size", () => {
    const css = readFileSync(join(repoRoot, "packages/ui/registry/avatar-stack/avatar-stack.css"), "utf8")
    expect(css).toMatch(/\[data-slot="avatar-stack-count"\]\s*\{[^}]*font-size:\s*0\.75rem;/)
  })

  it("finds text sizes off the scale", () => {
    expect(scanTextSizes("example.vue", [
      ".a { font-size: 0.75rem }",
      ".b { font-size: 0.6875rem }",
      ".c { font: 500 11px/1 sans-serif }",
      ".d { font-size: 15px }",
      ".e { font-size: 1.5rem }",
      ".f { font-size: max(0.85em, 0.75rem) }",
      ".avatar { font-size: 9px; height: 24px }",
      ".avatar { font-size: 15px }",
      "<i class=\"text-[10px]/3\" />",
      "<i class=\"text-[13px]\" />",
      "<text font-size=\"10\" />",
      "{ fontSize: \"12.5px\" }",
      ".avatar { font-size: 10px; height: 2rem }",
      ".avatar-count { height: 20px; font-size: 10px }",
    ].join("\n")).map(finding => finding.line)).toEqual([2, 3, 4, 8, 9, 11, 12, 13, 14])
  })

  describe("hand-written motion", () => {
    const motion = scanMotionSurfaces()

    it("has no hand-written motion outside the motion layer and the own-motion figures", () => {
      const found = motion.map(finding => `${finding.file}:${finding.line} ${finding.text}`)
      expect(found, `${found.length} × hand-written motion. Use the motion layer of @vite-hub/ui/motion or a motion helper. See docs/design/motion.md.\n${found.join("\n")}`).toEqual([])
    })

    it("lists only own-motion figures that exist, each with its reason", () => {
      const wrong = ownMotionFigures.filter(figure => !existsSync(join(repoRoot, figure.path)) || !figure.reason.trim()).map(figure => figure.path)
      expect(wrong, `Remove or explain these own-motion figures:\n${wrong.join("\n")}`).toEqual([])
    })

    const keyframes = collectKeyframes([["fixture.css", "@keyframes fade { from { opacity: 0 } } @keyframes rise { from { transform: translateY(4px) } } @keyframes turn { to { transform: rotate(1turn) } }"]])
    const lines = (file: string, text: string) => scanMotion(file, text, keyframes).map(finding => finding.line)

    it("finds CSS motion and leaves fades, colors, and spinners", () => {
      expect(lines("example.css", [
        "@keyframes rise { from { transform: translateY(4px) } }",
        "@keyframes fade { from { opacity: 0 } }",
        "@keyframes turn { to { transform: rotate(1turn) } }",
        ".a { animation: rise 200ms ease-out }",
        ".b { animation: fade 200ms ease-out; transition: opacity 150ms, color 150ms }",
        ".c { animation: turn 700ms linear infinite; transition: background-color 150ms ease-out }",
        ".d { transition: transform 150ms cubic-bezier(.2, .8, .2, 1) }",
        ".e { transition: 200ms }",
        ".f { transition-property: max-height }",
        "/* .g { transition: all 1s } */",
        ".h { transition: none; animation: none }",
        "button:active { transform: scale(.97) }",
        "button:hover { background: red; transform: none }",
        "button:active { scale:none }",
      ].join("\n"))).toEqual([1, 4, 7, 8, 9, 12])
    })

    it("finds Tailwind, Vue, WAAPI, and frame loop motion", () => {
      expect(lines("example.vue", [
        "<div class=\"transition-transform hover:bg-elevated\" />",
        "<div class=\"transition-colors animate-spin animate-pulse animate-none\" />",
        "<div class=\"motion-safe:active:scale-[.97] transition-[color,opacity]\" />",
        "<div class=\"animate-ping transition-[width]\" />",
        "<Transition enter-from-class=\"opacity-0 translate-y-1\">",
        "<Transition enter-from-class=\"opacity-0\">",
        "<!-- <div class=\"transition-all\" /> -->",
      ].join("\n"))).toEqual([1, 3, 4, 4, 5])
      expect(lines("example.ts", [
        "row.animate([{ backgroundColor: 'red' }, { backgroundColor: 'transparent' }], { duration: 300 })",
        "tab.animate([{ translate: '4px 0' }, { translate: '0 0' }], { duration: 220 })",
        "function loop() { box.style.width = `${width}px`; requestAnimationFrame(loop) }",
        "requestAnimationFrame(() => input.focus())",
        "// box.style.transition = 'transform 1s'",
      ].join("\n"))).toEqual([2, 3])
    })

    it("finds declarations that span lines and leaves fades that span lines", () => {
      expect(lines("example.vue", [
        "<template>",
        "  <UIcon class=\"size-3.5 transition group-open:rotate-90\" />",
        "  <div class=\"transition hover:text-highlighted\" :style=\"{ transition: 'opacity 1s' }\" />",
        "  <div :class=\"['transition-colors', open && 'rotate-180']\" />",
        "</template>",
        "<style scoped>",
        ".swap-enter-active {",
        "  transition:",
        "    opacity 180ms cubic-bezier(0.23, 1, 0.32, 1),",
        "    transform 180ms cubic-bezier(0.23, 1, 0.32, 1);",
        "}",
        ".fade {",
        "  transition:",
        "    opacity 180ms ease-out,",
        "    background-color 180ms ease-out;",
        "}",
        ".list { transition-property: opacity,",
        "  left }",
        ".pop {",
        "  animation:",
        "    rise 200ms ease-out;",
        "}",
        "</style>",
      ].join("\n"))).toEqual([2, 8, 17, 20])
      expect(lines("example.ts", [
        "const css = `.a {",
        "  transition:",
        "    color 150ms,",
        "    translate 150ms;",
        "}`",
        "Object.assign(panel.style, {",
        "  transition: `opacity 150ms,",
        "    scale 150ms`,",
        "  transitionProperty: fade,",
        "  color: 'red',",
        "})",
        "panel.style.setProperty('transition', 'width 200ms')",
        "panel.style.setProperty('transition', 'opacity 200ms')",
        "panel.style.transition = speed",
        "panel.style.width = '1px'",
      ].join("\n"))).toEqual([2, 7, 12])
    })
  })

  it("ignores issue references in TypeScript comments", () => {
    expect(scanSource("example.ts", [
      "// `#123` links to an issue.",
      "const value = 1 // See #abc.",
      "/* A comment with #123. */",
      "function empty() { /* #abc */ }",
    ].join("\n"))).toEqual([])
  })

  it("reports color literals in TypeScript strings at their original lines", () => {
    expect(scanSource("example.ts", [
      "/* #123",
      " * #abc */",
      "const color = '#123' // #abc",
      "const url = 'https://example.com/?color=#abc'",
      "const template = `prefix ${color} #def`",
    ].join("\n"))).toEqual([
      { file: "example.ts", line: 3, rule: "color literal", text: "#123" },
      { file: "example.ts", line: 4, rule: "color literal", text: "#abc" },
      { file: "example.ts", line: 5, rule: "color literal", text: "#def" },
    ])
  })
})
