import { readdirSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { parse, stringify } from "yaml"

export const VALID_PRIMITIVES = [
  "agent",
  "analytics",
  "auth",
  "blob",
  "browser",
  "bundle",
  "channels",
  "choices",
  "cli",
  "comments",
  "compress",
  "connections",
  "console",
  "content",
  "core",
  "daemon",
  "database",
  "device",
  "doctor",
  "docs",
  "email",
  "env",
  "flags",
  "forge",
  "forms",
  "gateways",
  "i18n",
  "kit",
  "kv",
  "logs",
  "markdown-template",
  "mcp",
  "payments",
  "presets",
  "web-push",
  "queue",
  "quotas",
  "rate-limit",
  "realtime",
  "runtime",
  "sandbox",
  "schedule",
  "search",
  "shell",
  "source",
  "sync",
  "ui",
  "web-container",
  "webhooks",
  "workflow",
  "workspace",
]

export const VALID_BREAKING_ACTIONS = ["codemod", "manual", "none"]

export const CHANGELOG_SECTION_KEYS = {
  Enhancements: "enhancements",
  Fixes: "fixes",
  Performance: "performance",
  Refactors: "refactors",
}

const VALID_PRIMITIVE_SET = new Set(VALID_PRIMITIVES)
const VALID_ACTION_SET = new Set(VALID_BREAKING_ACTIONS)

const SCOPE_ALIASES = {
  agents: "agent",
  cms: "content",
  codemods: "cli",
  "docs-site": "docs",
  internal: "core",
  node: "core",
  operations: "core",
  "vite-hub": "core",
  workflows: "workflow",
}

export function normalizePrimitive(scope) {
  if (typeof scope !== "string") return null
  const trimmed = scope.trim().toLowerCase()
  if (!trimmed) return null
  const primary = trimmed.split(",")[0]?.trim() ?? ""
  const mapped = SCOPE_ALIASES[primary] ?? primary
  return VALID_PRIMITIVE_SET.has(mapped) ? mapped : null
}

export function compareSemverDesc(a, b) {
  const parseParts = (version) => {
    const match = /^v(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(version)
    if (!match) return [0, 0, 0, ""]
    return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ""]
  }
  const pa = parseParts(a)
  const pb = parseParts(b)
  for (let index = 0; index < 3; index++) {
    if (pa[index] !== pb[index]) return pb[index] - pa[index]
  }
  if (pa[3] === pb[3]) return 0
  if (!pa[3]) return -1
  if (!pb[3]) return 1
  return String(pb[3]).localeCompare(String(pa[3]))
}

function parseBullet(line) {
  const raw = line.replace(/^-\s+/, "").trim()
  const scoped = /^\*\*([a-z0-9-]+)\*\*:\s+(.+)$/i.exec(raw)
  const scope = scoped ? scoped[1].toLowerCase() : null
  const rest = scoped ? scoped[2].trim() : raw
  const prMatch = /\(#(\d+)\)$/.exec(rest)
  const pr = prMatch ? Number(prMatch[1]) : null
  const text = prMatch ? rest.slice(0, prMatch.index).trim() : rest
  return { scope, text, pr, raw }
}

export function parseReleaseFile(source, filename = "") {
  const normalized = source.replace(/\r\n/g, "\n")
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized)
  if (!match) {
    throw new Error(`Missing YAML frontmatter${filename ? ` in ${filename}` : ""}.`)
  }
  const frontmatter = parse(match[1])
  if (!frontmatter || typeof frontmatter !== "object") {
    throw new Error(`Invalid YAML frontmatter${filename ? ` in ${filename}` : ""}.`)
  }
  const body = match[2].trim()

  const sections = {
    enhancements: [],
    fixes: [],
    performance: [],
    refactors: [],
  }
  const unknownSections = []
  let activeKey = null

  for (const line of body.split("\n")) {
    const heading = /^##\s+(.+)$/.exec(line.trim())
    if (heading) {
      const name = heading[1].trim()
      activeKey = CHANGELOG_SECTION_KEYS[name] ?? null
      if (!activeKey) unknownSections.push(name)
      continue
    }
    if (activeKey && /^-\s+/.test(line.trim())) {
      sections[activeKey].push(parseBullet(line.trim()))
    }
  }

  const breaking = Array.isArray(frontmatter.breaking)
    ? frontmatter.breaking.map((entry) => ({
        primitive: typeof entry?.primitive === "string" ? entry.primitive.trim() : "",
        summary: typeof entry?.summary === "string" ? entry.summary.trim() : "",
        action: typeof entry?.action === "string" ? entry.action.trim() : "",
        codemod: typeof entry?.codemod === "string" && entry.codemod.trim() ? entry.codemod.trim() : undefined,
        docs: typeof entry?.docs === "string" && entry.docs.trim() ? entry.docs.trim() : undefined,
      }))
    : []

  const highlights = Array.isArray(frontmatter.highlights)
    ? frontmatter.highlights.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean)
    : []

  const primitiveSet = new Set()
  for (const entry of breaking) {
    if (VALID_PRIMITIVE_SET.has(entry.primitive)) primitiveSet.add(entry.primitive)
  }
  for (const items of Object.values(sections)) {
    for (const item of items) {
      if (item.scope && VALID_PRIMITIVE_SET.has(item.scope)) primitiveSet.add(item.scope)
    }
  }

  const counts = {
    enhancements: sections.enhancements.length,
    fixes: sections.fixes.length,
    performance: sections.performance.length,
    refactors: sections.refactors.length,
    breaking: breaking.length,
  }

  return {
    version: typeof frontmatter.version === "string" ? frontmatter.version.trim() : "",
    date: typeof frontmatter.date === "string" ? frontmatter.date.trim() : "",
    title: typeof frontmatter.title === "string" ? frontmatter.title.trim() : "",
    highlights,
    example: frontmatter.example,
    hasUpgrade: "upgrade" in frontmatter,
    pullRequest: frontmatter.pullRequest,
    breaking,
    sections,
    counts,
    primitives: [...primitiveSet].sort(),
    unknownSections,
    hasBreakingList: Array.isArray(frontmatter.breaking),
    hasRawHighlights: frontmatter.highlights !== undefined,
  }
}

export function validateRelease(release, filename = "") {
  const errors = []
  const prefix = filename ? `${filename}: ` : ""

  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(release.version)) {
    errors.push(`${prefix}version must match vX.Y.Z (got "${release.version}").`)
  } else if (filename) {
    const expected = basename(filename, ".md")
    if (expected !== release.version) {
      errors.push(`${prefix}filename "${expected}" does not match frontmatter version "${release.version}".`)
    }
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(release.date)) {
    errors.push(`${prefix}date must use YYYY-MM-DD format (got "${release.date}").`)
  } else {
    const parsed = new Date(`${release.date}T00:00:00Z`)
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== release.date) {
      errors.push(`${prefix}date "${release.date}" is not a valid calendar date.`)
    }
  }

  if (!release.title) {
    errors.push(`${prefix}title must be a non-empty string.`)
  }

  if (!release.hasRawHighlights || !release.highlights.length) {
    errors.push(`${prefix}highlights must contain at least one item.`)
  }

  if (release.highlights.length > 4) {
    errors.push(`${prefix}choose at most four highlights.`)
  }
  if (release.highlights.some(item => item.length > 180 || item.includes("\n"))) {
    errors.push(`${prefix}keep each highlight to one line of up to 180 characters.`)
  }
  if (release.example != null) {
    const { language, code, primitive, result, demo } = release.example
    if (demo != null && !(demo === "etag" && primitive === "compress") && !(demo === "retry" && primitive === "console")) {
      errors.push(`${prefix}example.demo must be etag for compress or retry for console.`)
    }
    if (!release.primitives.includes(primitive)) errors.push(`${prefix}example.primitive must match a change in this release.`)
    if (typeof result !== "string" || !result.trim() || result.length > 180 || result.includes("\n")) {
      errors.push(`${prefix}example.result must be one line of up to 180 characters.`)
    }
    if (!["ts", "sh"].includes(language) || typeof code !== "string" || !code.trim() || code.includes("```") || code.trim().split("\n").length > 8) {
      errors.push(`${prefix}example must contain 1 to 8 lines of ts or sh without fences.`)
    }
  }
  if (release.hasUpgrade) {
    errors.push(`${prefix}move upgrade instructions to the affected breaking entries.`)
  }
  if (release.pullRequest != null && (!Number.isSafeInteger(release.pullRequest) || release.pullRequest < 1)) {
    errors.push(`${prefix}pullRequest must be a positive number.`)
  }

  if (!release.hasBreakingList) {
    errors.push(`${prefix}breaking must be present as a list (use [] when none).`)
  }

  for (const [index, item] of release.breaking.entries()) {
    if (!VALID_PRIMITIVE_SET.has(item.primitive)) {
      errors.push(`${prefix}breaking[${index}].primitive "${item.primitive}" is not a valid primitive.`)
    }
    if (!item.summary) {
      errors.push(`${prefix}breaking[${index}].summary must be non-empty.`)
    }
    if (!VALID_ACTION_SET.has(item.action)) {
      errors.push(`${prefix}breaking[${index}].action must be one of ${VALID_BREAKING_ACTIONS.join(", ")} (got "${item.action}").`)
    }
    if (item.action === "codemod" && !item.codemod) {
      errors.push(`${prefix}breaking[${index}].codemod is required when action is "codemod".`)
    }
  }

  for (const section of release.unknownSections) {
    errors.push(`${prefix}unknown section heading "## ${section}". Allowed: ${Object.keys(CHANGELOG_SECTION_KEYS).join(", ")}.`)
  }

  for (const [sectionKey, items] of Object.entries(release.sections)) {
    for (const [index, item] of items.entries()) {
      if (item.scope && !VALID_PRIMITIVE_SET.has(item.scope)) {
        errors.push(`${prefix}${sectionKey}[${index}] has unknown primitive scope "${item.scope}".`)
      }
      if (!item.text) {
        errors.push(`${prefix}${sectionKey}[${index}] must have non-empty text.`)
      }
    }
  }

  const totalItems = release.counts.enhancements + release.counts.fixes + release.counts.performance + release.counts.refactors + release.counts.breaking
  if (totalItems === 0 && !release.pullRequest) {
    errors.push(`${prefix}release must include at least one breaking or changelog entry.`)
  }

  return errors
}

export function loadReleases(releasesDir) {
  const files = readdirSync(releasesDir)
    .filter((file) => /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.md$/.test(file))
    .sort((a, b) => compareSemverDesc(basename(a, ".md"), basename(b, ".md")))
  return files.map((file) => {
    const source = readFileSync(join(releasesDir, file), "utf8")
    return { file, ...parseReleaseFile(source, file) }
  })
}

export function parseConventionalCommit(subject) {
  const match = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s+(.+)$/.exec(subject.trim())
  if (!match) return null
  const type = match[1]
  const rawScope = match[2] ?? ""
  const breaking = Boolean(match[3])
  const rest = match[4].trim()
  const prMatch = /\(#(\d+)\)$/.exec(rest)
  const pr = prMatch ? Number(prMatch[1]) : null
  const description = prMatch ? rest.slice(0, prMatch.index).trim() : rest
  const scope = normalizePrimitive(rawScope) ?? "core"
  return { type, scope, breaking, description, pr }
}

function sentenceCase(text) {
  if (!text) return ""
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function generateReleaseNotes({ version, date, title, commits, summary, pullRequest }) {
  const sections = {
    Enhancements: [],
    Fixes: [],
    Performance: [],
    Refactors: [],
  }
  const breaking = []
  const migrations = new Map()
  for (const { pr, summary: instruction } of summary?.migrations ?? []) {
    if (!instruction.trim() || migrations.has(pr)) throw new Error(`Expected one migration instruction for #${pr}.`)
    migrations.set(pr, instruction.trim())
  }
  const seen = new Set()

  for (const subject of commits) {
    const parsed = parseConventionalCommit(subject)
    if (!parsed) continue
    if (/^repair main after\b/i.test(parsed.description)) continue
    const key = `${parsed.type}:${parsed.scope}:${parsed.description}`
    if (seen.has(key)) continue
    seen.add(key)

    const prSuffix = parsed.pr ? ` (#${parsed.pr})` : ""
    const bullet = `- **${parsed.scope}**: ${sentenceCase(parsed.description)}${prSuffix}`

    const migration = migrations.get(parsed.pr)
    if (parsed.breaking || migration) {
      migrations.delete(parsed.pr)
      breaking.push({
        primitive: parsed.scope,
        summary: `${migration ?? sentenceCase(parsed.description)}${prSuffix}`,
        action: "manual",
      })
    }

    if (parsed.type === "feat") sections.Enhancements.push(bullet)
    else if (parsed.type === "fix") sections.Fixes.push(bullet)
    else if (parsed.type === "perf") sections.Performance.push(bullet)
    else if (parsed.type === "refactor") sections.Refactors.push(bullet)
  }

  if (migrations.size) throw new Error(`Migration PRs missing from this release: ${[...migrations.keys()].join(", ")}`)

  const highlights = [...sections.Enhancements, ...sections.Fixes, ...sections.Performance]
    .map(line => parseBullet(line).text).filter(text => text.length <= 180).slice(0, 4)

  const frontmatter = {
    version,
    date,
    title: title ?? summary?.title ?? `ViteHub ${version}`,
    pullRequest,
    example: summary?.example ?? undefined,
    highlights: summary?.highlights ?? (highlights.length ? highlights : [`ViteHub ${version} release.`]),
    breaking,
  }

  const bodyParts = []
  for (const [heading, items] of Object.entries(sections)) {
    if (!items.length) continue
    bodyParts.push(`## ${heading}\n\n${items.join("\n")}`)
  }

  return `---\n${stringify(frontmatter).trimEnd()}\n---\n\n${bodyParts.join("\n\n")}\n`
}

export function formatGitHubReleaseBody(release) {
  const { version, title, highlights, example, breaking, pullRequest } = release
  const lines = [`### ${title}`, "", highlights[0]]
  if (example) {
    lines.push("", "<details><summary>Code and expected result</summary>", "",
      "```" + example.language, example.code.trimEnd(), "```", "", example.result, "", "</details>")
  }
  if (highlights.length > 1) lines.push("", ...highlights.slice(1).map(item => `- ${item}`))

  if (breaking.length) {
    const label = breaking.length === 1 ? "breaking change" : "breaking changes"
    lines.push("", `[${breaking.length} ${label}](https://vitehub.dev/releases?breaking=1#${version})`)
  }
  if (pullRequest) {
    lines.push("", `[Full changelog in #${pullRequest}](https://github.com/vite-hub/vitehub/pull/${pullRequest})`)
  } else {
    lines.push("", `[Release notes](https://vitehub.dev/releases#${version})`)
  }
  return `${lines.join("\n")}\n`
}
