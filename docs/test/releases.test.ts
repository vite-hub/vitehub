import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import vitehub from "vite-hub/package.json" with { type: "json" }
import { releases } from "../modules/vitehub-docs/release-data.ts"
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

  it("shows no release that is newer than the package, in the badge and in the list", () => {
    expect(releases[0]?.version).toBe(`v${vitehub.version}`)
    expect(config.docs?.site?.badge).toMatchObject({ label: `v${vitehub.version}`, to: "/releases" })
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
    expect(body).toContain("[1 breaking change](https://vitehub.dev/releases?breaking=1#v0.12.0)")
    expect(body).not.toContain("## Enhancements")
    expect(body).not.toContain("## Performance")
    expect(body).not.toContain("#7002")
  })

  it("uses the same short summary on both surfaces and keeps migration data separate", () => {
    const summary = {
      title: "Send smaller responses",
      highlights: ["Let the browser reuse a cached response."],
      migrations: [{ pr: 6644, summary: "Shorten keys over 512 bytes." }],
      example: { primitive: "compress", result: "An unchanged response returns 304.", language: "ts", code: "vitehub({ compress: true })" },
    }
    const markdown = generateReleaseNotes({
      version: "v0.12.0", date: "2026-12-12", pullRequest: 6812, summary,
      commits: ["feat(compress): add compression (#6808)", "fix(kv)!: limit keys (#6644)"],
    })
    const parsed = parseReleaseFile(markdown)
    expect(validateRelease(parsed)).toEqual([])
    expect(parsed).toMatchObject({ title: summary.title, highlights: summary.highlights, example: summary.example })
    expect(parsed.breaking[0].summary).toBe("Shorten keys over 512 bytes. (#6644)")
    expect(parsed.sections.enhancements[0].pr).toBe(6808)

    const body = formatGitHubReleaseBody(parsed)
    expect(body).toContain("```ts\nvitehub({ compress: true })\n```")
    expect(body).toContain(summary.example.result)
    expect(body).not.toContain("Shorten keys")
    expect(body).toContain("<details><summary>Code and expected result</summary>")
    expect(body).toContain("[1 breaking change]")
    expect(body).toContain("https://github.com/vite-hub/vitehub/pull/6812")
    expect(body).not.toContain("#6644")
  })

  it("keeps a docs-only release readable without inventing features or migrations", () => {
    const markdown = generateReleaseNotes({
      version: "v0.12.1", date: "2026-12-18", pullRequest: 6850,
      commits: ["docs(kv): explain key limits (#7002)"],
      summary: { title: "Check key limits", highlights: ["Check key sizes before migration."], example: null, migrations: [] },
    })
    const parsed = parseReleaseFile(markdown)
    expect(validateRelease(parsed)).toEqual([])
    expect(formatGitHubReleaseBody(parsed)).toBe([
      "### Check key limits", "", "Check key sizes before migration.", "",
      "[Full changelog in #6850](https://github.com/vite-hub/vitehub/pull/6850)", "",
    ].join("\n"))
  })

  it("scopes migrations from fixes by PR and preserves other breaking commits", () => {
    const input = {
      version: "v0.13.0", date: "2026-12-14",
      commits: ["fix(auth): enforce unique roles (#7020)", "feat(console)!: remove project connections (#6866)"],
      summary: { title: "Manage roles", highlights: ["Roles are unique within each organization."],
        migrations: [{ pr: 7020, summary: "Remove duplicate roles." }] },
    }
    const file = generateReleaseNotes(input)
    const release = parseReleaseFile(file)
    expect(release.breaking).toMatchObject([
      { primitive: "auth", summary: "Remove duplicate roles. (#7020)" },
      { primitive: "console", summary: "Remove project connections (#6866)" },
    ])
    expect(formatGitHubReleaseBody(release)).toContain("[2 breaking changes]")
    expect(() => generateReleaseNotes({ ...input, commits: [] })).toThrow("7020")
    const legacy = parseReleaseFile(file.replace("breaking:", "upgrade: Do everything.\nbreaking:"))
    expect(validateRelease(legacy)).toEqual([expect.stringContaining("move upgrade instructions")])
    expect(validateRelease({ ...release, highlights: ["x".repeat(181)] })).toEqual([expect.stringContaining("180 characters")])
  })

  it.each(["etag", "retry"])("does not show the %s demo on unrelated primitives", (demo) => {
    const release = loadReleases(releasesDir).find(item => item.version === "v0.11.0")
    expect(validateRelease({ ...release, example: { ...release.example, demo } })).toEqual([
      expect.stringContaining("example.demo"),
    ])
  })

  it("rejects long summaries, invalid links and code that escapes the example", () => {
    const [release] = loadReleases(releasesDir)
    const errors = validateRelease({
      ...release, highlights: Array(5).fill("Change"), pullRequest: -1,
      example: { language: "ts", code: "value\n```\n## Fake heading" },
    })
    expect(errors).toEqual([
      expect.stringContaining("four highlights"),
      expect.stringContaining("example.primitive"),
      expect.stringContaining("example.result"),
      expect.stringContaining("without fences"),
      expect.stringContaining("pullRequest"),
    ])
  })
})
