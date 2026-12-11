import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import config from "../nuxt.config"
import {
  formatGitHubReleaseBody,
  generateReleaseNotes,
  loadReleases,
  parseReleaseFile,
  validateRelease,
} from "../scripts/releases.mjs"

const releasesDir = resolve(import.meta.dirname, "../releases")

describe("docs/releases", () => {
  it("loads and validates every checked-in release file", () => {
    const releases = loadReleases(releasesDir)
    const backfillVersions = releases.map(release => release.version)
      .filter(version => version === "v0.11.0" || version === "v0.10.0")
    expect(backfillVersions).toEqual(["v0.11.0", "v0.10.0"])

    for (const release of releases) {
      expect(validateRelease(release, release.file)).toEqual([])
      expect(release.counts.breaking).toBe(release.breaking.length)
    }
  })

  it("links the site badge to the release list and labels it with the newest release", () => {
    const [latest] = loadReleases(releasesDir)
    expect(config.docs?.site?.badge).toMatchObject({ label: latest?.version, to: "/releases" })
  })

  it.each([
    "breaking: { primitive: queue, summary: Changed queue sends., action: manual }",
    "breaking:",
  ])("rejects a non-list breaking field (%s)", (breaking) => {
    const parsed = parseReleaseFile([
      "---",
      "version: v0.12.0",
      "date: 2026-12-17",
      "title: Invalid breaking field",
      "highlights: [Something changed.]",
      breaking,
      "---",
      "",
      "## Enhancements",
      "",
      "- **queue**: Added helper.",
    ].join("\n"), "v0.12.0.md")

    expect(validateRelease(parsed, "v0.12.0.md")).toEqual([
      "v0.12.0.md: breaking must be present as a list (use [] when none).",
    ])
  })

  it("rejects invalid primitives and missing breaking actions", () => {
    const parsed = parseReleaseFile([
      "---",
      "version: v0.12.0",
      "date: 2026-12-17",
      "title: Invalid example",
      "highlights:",
      "  - Something changed.",
      "breaking:",
      "  - primitive: unknown-thing",
      "    summary: Changed API.",
      "    action: maybe",
      "  - primitive: kv",
      "    summary: Codemod change without command.",
      "    action: codemod",
      "---",
      "",
      "## Enhancements",
      "",
      "- **kv**: Added helper.",
    ].join("\n"), "v0.12.0.md")

    const errors = validateRelease(parsed, "v0.12.0.md")
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining("unknown-thing"),
      expect.stringContaining("action must be one of codemod, manual, none"),
      expect.stringContaining("codemod is required"),
    ]))
  })

  it("generates structured release notes from conventional commits", () => {
    const markdown = generateReleaseNotes({
      version: "v0.12.0",
      date: "2026-12-17",
      title: "Test release",
      commits: [
        "feat(database)!: require explicit pool size (#7001)",
        "fix(kv): normalize trailing slash (#7002)",
        "perf(docs): trim unused CSS (#7003)",
        "refactor(agent): simplify runner state (#7004)",
        "fix: repair main after abc1234 (#7005)",
      ],
    })

    const parsed = parseReleaseFile(markdown, "v0.12.0.md")
    expect(validateRelease(parsed, "v0.12.0.md")).toEqual([])
    expect(parsed.breaking).toEqual([
      {
        primitive: "database",
        summary: "Require explicit pool size (#7001)",
        action: "manual",
        codemod: undefined,
        docs: undefined,
      },
    ])
    expect(parsed.counts).toEqual({
      enhancements: 1,
      fixes: 1,
      performance: 1,
      refactors: 1,
      breaking: 1,
    })

    const body = formatGitHubReleaseBody(parsed)
    expect(body).toContain("## Breaking Changes")
    expect(body).toContain("## Enhancements")
    expect(body).toContain("## Performance")
    expect(body).not.toContain("https://vitehub.dev/releases")
  })
})
