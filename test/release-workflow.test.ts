import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { execFileSync } from "node:child_process"

import { describe, expect, it } from "vitest"
import { isMap, isSeq, parseDocument } from "yaml"

import { generateReleaseNotes } from "../docs/scripts/releases.mjs"
import viteConfig from "../vite.config.ts"
import { tempDirSync } from "./utils/temp-dir.ts"

const repoRoot = resolve(import.meta.dirname, "..")
const workflow = readFileSync(resolve(repoRoot, ".github/workflows/release.yml"), "utf8")
const consoleImage = readFileSync(resolve(repoRoot, ".github/workflows/console-image.yml"), "utf8")
const appImage = readFileSync(resolve(repoRoot, ".github/workflows/app-image.yml"), "utf8")
const verifier = readFileSync(resolve(repoRoot, ".github/actions/verify-release/action.yml"), "utf8")
const ciWorkflow = readFileSync(resolve(repoRoot, ".github/workflows/ci.yml"), "utf8")
const previewWorkflow = ciWorkflow.slice(ciWorkflow.indexOf("  publish-preview:\n"))

function pinned(action: string) {
  return new RegExp(`uses: ${action}@[0-9a-f]{40} # v\\d+\\.\\d+\\.\\d+\\n`)
}

function job(name: string) {
  const start = workflow.indexOf(`  ${name}:\n`)
  if (start === -1) throw new Error(`Missing ${name} release job`)

  const nextJob = workflow.slice(start + 1).search(/^  [a-z][\w-]*:\n/m)
  return nextJob === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + nextJob)
}

const verify = job("verify")
const publishNpm = job("publish-npm")
const githubRelease = job("github-release")

function releaseStep(jobName: string, stepName: string) {
  const steps = parseDocument(workflow).getIn(["jobs", jobName, "steps"], true)
  if (!isSeq(steps)) throw new Error(`Missing ${jobName} steps`)
  const step = steps.items.find(item => isMap(item) && item.get("name") === stepName)
  const script = isMap(step) ? step.get("run") : undefined
  if (typeof script !== "string") throw new TypeError(`Missing ${stepName} script`)
  return script
}

function releaseMetadata(eventName: string, ref: string, refName: string) {
  const step = "      - name: Resolve release metadata\n"
  const start = verify.indexOf(step)
  const runMarker = "        run: |\n"
  const runStart = verify.indexOf(runMarker, start)
  const scriptStart = runStart + runMarker.length
  const scriptEnd = verify.indexOf("\n      - name:", scriptStart)
  if (start === -1 || runStart === -1 || scriptEnd === -1) throw new Error("Missing release metadata script")
  const script = verify.slice(scriptStart, scriptEnd).replace(/^ {10}/gm, "")
  const directory = tempDirSync("vitehub-release-metadata-")
  const output = join(directory, "output")
  execFileSync("bash", ["-euo", "pipefail", "-c", script], {
    cwd: directory,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: eventName,
      GITHUB_OUTPUT: output,
      GITHUB_REF: ref,
      GITHUB_REF_NAME: refName,
      GITHUB_RUN_ATTEMPT: "3",
      GITHUB_RUN_ID: "42",
      GITHUB_SHA: "a".repeat(40),
    },
  })
  return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map(line => line.split("=", 2)))
}

describe("release workflow authority", () => {
  it("serializes every npm-mutating release", () => {
    expect(workflow).toContain(
      "concurrency:\n  group: npm-release\n  cancel-in-progress: false\n  queue: max",
    )
    expect(workflow).not.toContain("release-${{ github.ref }}")
  })

  it("grants each job only its required authority", () => {
    expect(workflow).toContain("\npermissions: {}\n")
    expect(verify).toMatch(/permissions:\n      contents: read\n/)
    expect(verify).not.toContain("id-token:")
    expect(verify).not.toContain("contents: write")

    expect(publishNpm).toContain("environment: npm-release")
    expect(publishNpm).toContain("Configure required reviewers and release-tag protection")
    expect(publishNpm).toMatch(/permissions:\n      contents: read\n      id-token: write\n/)
    expect(publishNpm).not.toContain("contents: write")
    expect(publishNpm).toContain(
      'node-version: "24"\n          working-directory: trusted-source\n          run-install: false\n          cache: false',
    )
    expect(publishNpm).not.toContain("voidzero-dev/setup-vp@v1")

    expect(githubRelease).toMatch(/permissions:\n      contents: write\n      pull-requests: read\n/)
    expect(githubRelease).not.toContain("pull-requests: write")
    expect(githubRelease).not.toContain("id-token:")
  })

  it("publishes only from a tag, including a tag dispatch", () => {
    expect(verify).toContain("uses: ./.github/actions/verify-release")
    expect(verifier).toContain("Dry-run npm package publish")
    for (const verifying of [verify, verifier]) {
      expect(verifying).not.toContain("Publish packages to npm")
      expect(verifying).not.toContain("gh release create")
    }

    const publishGate = "if: needs.verify.outputs.publish == 'true' && github.repository == 'vite-hub/vitehub'"
    expect(publishNpm.indexOf(publishGate)).toBeLessThan(publishNpm.indexOf("    steps:"))
    expect(githubRelease.indexOf(publishGate)).toBeLessThan(githubRelease.indexOf("    steps:"))
    expect(workflow).not.toContain("pull_request_target")
    expect(releaseMetadata("push", "refs/tags/v1.2.3", "v1.2.3")).toMatchObject({ publish: "true", version: "1.2.3" })
    expect(releaseMetadata("workflow_dispatch", "refs/tags/v1.2.3", "v1.2.3")).toMatchObject({ publish: "true", version: "1.2.3" })
    expect(releaseMetadata("workflow_dispatch", "refs/heads/main", "main")).toMatchObject({ publish: "false", version: "0.0.0-dev.42" })
    expect(releaseMetadata("push", "refs/heads/main", "main")).toMatchObject({ publish: "false", version: "0.0.0-dev.42" })
    expect(verify).toContain("exact: ${{ steps.release.outputs.publish }}")
    expect(verifier).toContain('root.version !== process.env.RELEASE_VERSION')
    expect(verifier).toContain('manifest.version !== process.env.RELEASE_VERSION')
  })

  it("publishes the Console image from the verified release, including a tag dispatch", () => {
    const publishConsole = job("publish-console")
    expect(publishConsole).toContain("needs: github-release")
    expect(publishConsole).toContain("startsWith(github.ref, 'refs/tags/v')")
    expect(publishConsole).toContain("uses: ./.github/workflows/console-image.yml")
    expect(consoleImage).toContain("  workflow_call:\n")
    expect(consoleImage).not.toContain("  push:\n")
    expect(consoleImage).not.toContain("  workflow_dispatch:")
  })

  it("publishes the main Console image on a schedule", () => {
    expect(consoleImage).toMatch(/^  schedule:\n    - cron: /m)
    const publishEvents = [...appImage.matchAll(/fromJSON\('(\[[^']*\])'\), github\.event_name/g)].map(match => match[1])
    expect(publishEvents).toEqual(Array.from({ length: 2 }, () => '["push", "schedule", "workflow_dispatch"]'))
  })
})

describe("release workflow artifact handoff", () => {
  it("uploads one bounded immutable tarball set after verification", () => {
    expect(verify.indexOf("Upload verified release workspace")).toBeGreaterThan(verify.indexOf("uses: ./.github/actions/verify-release"))
    expect(verify.indexOf("Upload verified release workspace")).toBeGreaterThan(verify.indexOf("Write release metadata"))
    expect(verify).toMatch(pinned("actions/upload-artifact"))
    expect(verify).toContain('artifact_name="release-packages-${GITHUB_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"')
    expect(verify).toContain(".release/release-metadata.json")
    expect(verify).toContain(".release/npm")
    expect(verify).not.toMatch(/^\s+packages\s*$/m)
    expect(verify).not.toContain("pnpm-lock.yaml")
    expect(verify).not.toContain("pnpm-workspace.yaml")
    expect(verify).toContain("if-no-files-found: error")
    expect(verify).toContain("overwrite: false")
    expect(verify).toContain("retention-days: 35")
    expect(verify).not.toMatch(/\n\s+path: (?:\.|\.\/|packages\/\*\*)\s*\n/)
  })

  it("feeds the same verified artifact through npm publication to the GitHub release", () => {
    const uploadPathBlock = verify.match(/- name: Upload verified release workspace[\s\S]*?\n          path: \|\n((?:            \S.*\n)+)/)?.[1]
    if (!uploadPathBlock) throw new Error("Missing release artifact upload paths")
    const uploadPaths = uploadPathBlock.trim().split("\n").map(path => path.trim())
    const uploadRoot = uploadPaths
      .map(path => path.split("/"))
      .reduce((root, path) => root.filter((part, index) => path[index] === part))
      .join("/")
    const downloadedPath = (path: string) => `release-data/${path.slice(uploadRoot.length + 1)}`

    expect(uploadRoot).toBe(".release")
    for (const downstream of [publishNpm, githubRelease]) {
      expect(downstream).toMatch(pinned("actions/download-artifact"))
      expect(downstream).toContain("name: ${{ needs.verify.outputs.artifact_name }}")
      expect(downstream).toContain("EXPECTED_ARTIFACT_DIGEST: ${{ needs.verify.outputs.artifact_digest }}")
    }

    expect(publishNpm).toContain("needs: verify")
    expect(githubRelease).toContain("needs: [verify, publish-npm]")
    expect(githubRelease).not.toContain("actions/checkout@")
    expect(publishNpm).toContain("Checkout trusted release verifier")
    expect(publishNpm).toMatch(pinned("actions/checkout"))
    expect(publishNpm).toContain("persist-credentials: false")
    expect(publishNpm).toContain("ref: ${{ github.sha }}")
    expect(publishNpm).toContain('test "$(git -C trusted-source rev-parse HEAD)" = "$GITHUB_SHA"')
    expect(publishNpm).toContain("--workspace trusted-source")
    expect(publishNpm).toContain('--workspace-version "$EXPECTED_VERSION"')
    expect(publishNpm).toContain("trusted-source/.github/scripts/release-packages.mjs publish")
    expect(publishNpm).toContain(`--manifest ${downloadedPath(".release/npm")}/release-manifest.json`)
    expect(publishNpm).toContain('readFileSync("release-metadata.json", "utf8")')
    expect(publishNpm).not.toContain("release-data/.github/scripts")
    expect(publishNpm).not.toContain("vp install")
    expect(publishNpm).not.toContain("vp pm publish")
    expect(publishNpm).toContain("timeout-minutes: 360")
    expect(githubRelease).toContain(`metadata=${downloadedPath(".release/release-metadata.json").replace("release-data/", "")}`)
    expect(publishNpm.indexOf("Revalidate release tag")).toBeLessThan(publishNpm.indexOf("Publish packages to npm"))
    for (const authorityJob of [publishNpm, githubRelease]) {
      expect(authorityJob).toContain('gh api "repos/${GH_REPO}/commits/${')
      expect(authorityJob).toContain("live_tag_commit")
      expect(authorityJob).toContain('live_tag_commit" != "$artifact_commit')
    }
  })

  it("retains safe resume behavior", () => {
    expect(publishNpm).toContain("release-packages.mjs publish")
    expect(githubRelease).toContain('gh release view "$release_tag"')
    expect(githubRelease).toContain('gh release create "$release_tag"')
    expect(githubRelease).toContain('--title "$release_tag"')
    expect(githubRelease).not.toContain("--generate-notes")
    expect(githubRelease).toContain("releases/generate-notes")
    expect(githubRelease).toContain("(( ${#notes} > 120000 ))")
    expect(githubRelease).toContain("--notes-file -")
    expect(githubRelease).not.toContain("releases/latest")
  })

  describe("GitHub release notes", () => {
    const metadataScript = releaseStep("verify", "Write release metadata")
    const script = releaseStep("github-release", "Create GitHub release")

    const commitSha = "a".repeat(40)
    const digest = "b".repeat(64)

    function runReleaseNotes(options: {
      docsNotes?: string
      generateNotesBody?: string
      prevDocsExists?: boolean
      pullsFail?: boolean
      pullsJson: unknown
      tagsJson?: unknown
    }) {
      const directory = tempDirSync("vitehub-release-notes-")
      const pullsFile = join(directory, "pulls.json")
      const tagsFile = join(directory, "tags.json")
      const generatedFile = join(directory, "generated.txt")
      const createdFile = join(directory, "created.txt")
      const callsFile = join(directory, "calls.log")
      writeFileSync(pullsFile, JSON.stringify(options.pullsJson))
      writeFileSync(tagsFile, JSON.stringify(options.tagsJson ?? [{ name: "v0.11.0" }, { name: "v0.10.0" }]))
      writeFileSync(generatedFile, options.generateNotesBody ?? "## What's Changed\n- fallback\n\n**Full Changelog**: https://github.com/vite-hub/vitehub/compare/v0.10.0...v0.11.0")
      writeFileSync(callsFile, "")
      const verifyDirectory = join(directory, "verify")
      mkdirSync(join(verifyDirectory, ".release"), { recursive: true })
      mkdirSync(join(verifyDirectory, "docs/releases"), { recursive: true })
      symlinkSync(join(repoRoot, "docs/scripts"), join(verifyDirectory, "docs/scripts"), "dir")
      if (options.docsNotes !== undefined) {
        writeFileSync(join(verifyDirectory, "docs/releases/v0.11.0.md"), options.docsNotes)
      }
      execFileSync("bash", ["-euo", "pipefail", "-c", metadataScript], {
        cwd: verifyDirectory,
        env: {
          ...process.env,
          GITHUB_REF: "refs/tags/v0.11.0",
          GITHUB_REF_NAME: "v0.11.0",
          GITHUB_RUN_ID: "42",
          GITHUB_SHA: commitSha,
          RELEASE_ARTIFACT_NAME: "release-packages-test",
          RELEASE_NPM_TAG: "latest",
          RELEASE_PRERELEASE: "false",
          RELEASE_PUBLISH: "true",
          RELEASE_VERSION: "0.11.0",
        },
      })
      writeFileSync(join(directory, "release-metadata.json"), readFileSync(join(verifyDirectory, ".release/release-metadata.json")))
      const stdout = execFileSync("bash", ["--noprofile", "--norc", "-c", `
          gh() {
            printf '%s\\n' "$*" >> "$CALLS_FILE"
            case "$1:$2" in
              api:repos/vite-hub/vitehub/commits/v0.11.0) echo "$ARTIFACT_SHA" ;;
              release:view) return 1 ;;
              api:repos/vite-hub/vitehub/contents/docs/releases/v0.10.0.md*)
                if [[ "$PREV_DOCS_EXISTS" == "1" ]]; then echo "{}"; else return 1; fi
                ;;
              api:repos/vite-hub/vitehub/tags*)
                cat "$TAGS_FILE"
                ;;
              api:repos/vite-hub/vitehub/pulls*)
                if [[ "$PULLS_FAIL" == "1" ]]; then return 1; fi
                cat "$PULLS_FILE"
                ;;
              api:repos/vite-hub/vitehub/releases/generate-notes) cat "$GENERATED_FILE" ;;
              release:create) cat > "$CREATED_FILE" ;;
              *) return 1 ;;
            esac
          }
          ${script}
        `], {
        cwd: directory,
        encoding: "utf8",
        env: {
          ...process.env,
          ARTIFACT_SHA: commitSha,
          CALLS_FILE: callsFile,
          CREATED_FILE: createdFile,
          EXPECTED_ARTIFACT_DIGEST: digest,
          EXPECTED_ARTIFACT_NAME: "release-packages-test",
          GENERATED_FILE: generatedFile,
          GH_REPO: "vite-hub/vitehub",
          GH_TOKEN: "test-token",
          GITHUB_REF_NAME: "v0.11.0",
          GITHUB_RUN_ID: "42",
          GITHUB_SHA: commitSha,
          PREV_DOCS_EXISTS: options.prevDocsExists === false ? "0" : "1",
          PULLS_FAIL: options.pullsFail ? "1" : "0",
          PULLS_FILE: pullsFile,
          TAGS_FILE: tagsFile,
        },
      })
      return {
        body: readFileSync(createdFile, "utf8").trimEnd(),
        calls: readFileSync(callsFile, "utf8").trim().split("\n"),
        stdout,
      }
    }

    it("uses the release PR for the exact merge commit from this repository", () => {
      const exactMatch = runReleaseNotes({
        pullsJson: [
          {
            body: "> v0.11.0 is the next major release.\n\n## 👉 Changelog\n\n### 🚀 Enhancements\n\n- from fork\n",
            head: { ref: "release/v0.11.0", repo: { full_name: "attacker/vitehub" } },
            merge_commit_sha: commitSha,
            merged_at: "2026-12-10T14:00:00Z",
          },
          {
            body: "> v0.11.0 is the next major release.\n\n## 👉 Changelog\n\n### 🩹 Fixes\n\n- rolled back attempt\n",
            head: { ref: "release/v0.11.0", repo: { full_name: "vite-hub/vitehub" } },
            merge_commit_sha: "c".repeat(40),
            merged_at: "2026-12-10T15:00:00Z",
          },
          {
            body: "> v0.11.0 is the next major release.\r\n>\r\n> **Timetable**: to be announced.\r\n\r\n## 👉 Changelog\r\n\r\n[compare changes](https://github.com/vite-hub/vitehub/compare/v0.10.0...v0.11.0)\r\n\r\n### 🚀 Enhancements\r\n\r\n- **blob:** cap empty page scans (#6572)\r\n\r\n### 🩹 Fixes\r\n\r\n- **database:** fail on missing table (#6638)\r\n",
            head: { ref: "release/v0.11.0", repo: { full_name: "vite-hub/vitehub" } },
            merge_commit_sha: commitSha,
            merged_at: "2026-12-10T13:49:20Z",
          },
        ],
      })
      expect(exactMatch.body).toBe([
        "[compare changes](https://github.com/vite-hub/vitehub/compare/v0.10.0...v0.11.0)",
        "",
        "### 🚀 Enhancements",
        "",
        "- **blob:** cap empty page scans (#6572)",
        "",
        "### 🩹 Fixes",
        "",
        "- **database:** fail on missing table (#6638)",
      ].join("\n"))
      expect(exactMatch.calls.some(call => call.includes("releases/generate-notes"))).toBe(false)
    })

    it("uses the most recent merged release PR during recovery", () => {
      const recoveryMatch = runReleaseNotes({
        pullsJson: [
          {
            body: "## 👉 Changelog\n\n### 🩹 Fixes\n\n- older attempt\n",
            head: { ref: "release/v0.11.0", repo: { full_name: "vite-hub/vitehub" } },
            merge_commit_sha: "d".repeat(40),
            merged_at: "2026-12-10T05:59:29Z",
          },
          {
            body: "## 👉 Changelog\n\n### 🚀 Enhancements\n\n- latest merged release PR\n",
            head: { ref: "release/v0.11.0", repo: { full_name: "vite-hub/vitehub" } },
            merge_commit_sha: "e".repeat(40),
            merged_at: "2026-12-10T13:49:20Z",
          },
        ],
      })
      expect(recoveryMatch.body).toBe("### 🚀 Enhancements\n\n- latest merged release PR")
    })

    it("uses generated notes when there is no release PR", () => {
      const fallbackOnMissing = runReleaseNotes({ pullsJson: [] })
      expect(fallbackOnMissing.body).toContain("## What's Changed")
      expect(fallbackOnMissing.calls.some(call => call.includes("releases/generate-notes"))).toBe(true)
    })

    it("uses generated notes when the pull request lookup fails", () => {
      const fallbackOnApiError = runReleaseNotes({ pullsFail: true, pullsJson: [] })
      expect(fallbackOnApiError.body).toContain("## What's Changed")
    })

    it("keeps only the compare link when release PR notes exceed the body limit", () => {
      const oversizedPrNotes = runReleaseNotes({
        pullsJson: [
          {
            body: `## 👉 Changelog\n\n[compare changes](https://github.com/vite-hub/vitehub/compare/v0.10.0...v0.11.0)\n\n### 🚀 Enhancements\n\n- ${"x".repeat(120_500)}\n`,
            head: { ref: "release/v0.11.0", repo: { full_name: "vite-hub/vitehub" } },
            merge_commit_sha: commitSha,
            merged_at: "2026-12-10T13:49:20Z",
          },
        ],
      })
      expect(oversizedPrNotes.body).toBe("[compare changes](https://github.com/vite-hub/vitehub/compare/v0.10.0...v0.11.0)")
    })

    it("keeps only the changelog link when generated notes exceed the body limit", () => {
      const oversizedFallback = runReleaseNotes({
        generateNotesBody: `## What's Changed\n- ${"y".repeat(120_500)}\n\n**Full Changelog**: https://github.com/vite-hub/vitehub/compare/v0.10.0...v0.11.0`,
        pullsJson: [],
      })
      expect(oversizedFallback.body).toBe("**Full Changelog**: https://github.com/vite-hub/vitehub/compare/v0.10.0...v0.11.0")
    })

    it("formats curated notes and warns when the previous stable release lacks notes", () => {
      const docsRelease = runReleaseNotes({
        docsNotes: [
          "---",
          "version: v0.11.0",
          "date: 2026-12-10",
          "title: Portable capabilities and Date instants",
          "highlights:",
          "  - One capabilities shape across primitives.",
          "breaking:",
          "  - primitive: core",
          "    summary: Import server helpers from vite-hub/server (#6277)",
          "    action: codemod",
          "    codemod: npx @vite-hub/codemods vite-hub-server",
          "  - primitive: database",
          "    summary: Run every postgres database on in-memory pglite in app tests",
          "      (#6581)",
          "    action: manual",
          "---",
          "",
          "## Enhancements",
          "",
          "- **database**: Run $query on SQLite (#6591)",
        ].join("\n"),
        pullsJson: [],
      })
      expect(docsRelease.body).toContain("### Portable capabilities and Date instants")
      expect(docsRelease.body).toContain("One capabilities shape across primitives.")
      expect(docsRelease.body).toContain("[2 breaking changes](https://vitehub.dev/releases?breaking=1#v0.11.0)")
      expect(docsRelease.body).not.toContain("## Enhancements")
      expect(docsRelease.body).not.toContain("npx @vite-hub/codemods")
      expect(docsRelease.body).toContain("https://vitehub.dev/releases#v0.11.0")
      expect(docsRelease.calls.some(call => call.includes("/pulls?"))).toBe(false)
      expect(docsRelease.calls.some(call => call.includes("releases/generate-notes"))).toBe(false)
      expect(docsRelease.stdout).not.toContain("::warning::")

      const checkedInNotes = readFileSync(new URL("../docs/releases/v0.11.0.md", import.meta.url), "utf8")
      const fromCheckedIn = runReleaseNotes({
        docsNotes: checkedInNotes,
        prevDocsExists: false,
        pullsJson: [],
      })
      expect(fromCheckedIn.body).toContain("### Run SQL without opening a transaction")
      expect(fromCheckedIn.body).toContain("```ts")
      expect(fromCheckedIn.body).toContain("db.$query")
      expect(fromCheckedIn.body).toContain("https://github.com/vite-hub/vitehub/pull/6625")
      expect(fromCheckedIn.body).toContain("https://vitehub.dev/releases?breaking=1#v0.11.0")
      expect(fromCheckedIn.body).not.toContain("## Breaking Changes")
      expect(fromCheckedIn.body.length).toBeLessThan(1400)
      expect(fromCheckedIn.stdout).toContain("::warning::Previous release tag v0.10.0 is missing docs/releases/v0.10.0.md.")
    })

    it("falls back when curated notes fail validation", () => {
      const docsNotes = generateReleaseNotes({
        version: "v0.11.0",
        date: "2026-12-10",
        title: "Invalid breaking field",
        commits: ["feat(database): Add a database helper"],
      }).replace("breaking: []", "breaking: {}")
      expect(docsNotes).toContain("breaking: {}")
      const release = runReleaseNotes({ docsNotes, pullsJson: [] })
      expect(release.body).toContain("## What's Changed")
      expect(release.calls.some(call => call.includes("releases/generate-notes"))).toBe(true)
    })

    it("decodes wrapped quoted YAML scalars from the notes generator", () => {
      const title = "ViteHub: Portable database handles, read replicas, and database connection settings across all hosts"
      const summary = "Database migration: Move connection options and replica settings into the portable database configuration before upgrading"
      const generated = generateReleaseNotes({
        version: "v0.11.0",
        date: "2026-12-10",
        title,
        commits: [`feat(database)!: ${summary}`],
      })
      expect(generated).toMatch(/title: "[^"\n]*\n +[^"\n]*"/)
      expect(generated).toMatch(/highlights:\n  - "[^"\n]*\n +[^"\n]*"/)
      expect(generated).toMatch(/summary: "[^"\n]*\n +[^"\n]*"/)
      const fromGenerator = runReleaseNotes({ docsNotes: generated, pullsJson: [] })
      expect(fromGenerator.body).toContain(`### ${title}\n`)
      expect(fromGenerator.body).toContain(`\n${summary}\n`)
      expect(fromGenerator.body).toContain("[1 breaking change]")
    })
  })

  it("validates and dry-runs the exact packed files before upload", () => {
    expect(verifier).toContain("const releaseNames = new Set")
    expect(verifier).toContain('["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]')
    expect(verifier).toContain("manifest[section][name] = process.env.RELEASE_VERSION")
    expect(verifier.indexOf("Pin release dependency versions")).toBeGreaterThan(verifier.indexOf('run: vp run --no-cache --filter "./packages/*" build'))
    expect(verifier.indexOf("Restore checked-in manifests")).toBeGreaterThan(verifier.indexOf("Pack immutable release tarballs"))
    expect(verifier.indexOf("Restore checked-in manifests")).toBeLessThan(verifier.indexOf("vp run test:contracts"))
    expect(verifier).toContain("--verify-reproducible")
    expect(verifier).toContain("release-packages.mjs verify")
    expect(verifier).toContain('--workspace-version "$RELEASE_VERSION"')
    expect(verifier).toContain('vp exec --filter @vite-hub/auth -- publint run "$tarball" --strict')
    expect(verifier).toContain("VITEHUB_RELEASE_MANIFEST")
    expect(verifier).toContain("release-packages.mjs publish")
    expect(verifier).toContain("--dry-run")
    expect(verifier).not.toContain("vp pm publish")
  })

  it("publishes packages from a fresh build of the root build selection", () => {
    const packageSelection = '--filter "./packages/*" build'
    expect(viteConfig.run?.tasks?.build).toEqual({ cache: false, command: `vp run --cache ${packageSelection}` })
    expect(verifier).toContain(`      run: vp run --no-cache ${packageSelection}\n`)
    expect(verifier).not.toContain("run: vp run build\n")
    expect(previewWorkflow).toContain(`- run: vp run --no-cache ${packageSelection}\n`)
    expect(previewWorkflow).not.toContain("- run: vp run build\n")
  })

  it("pins every external action in the OIDC job", () => {
    for (const reference of publishNpm.matchAll(/^\s+- uses: ([^\s]+)(?:\s+#\s+(.+))?$/gm)) {
      const uses = reference[1]!
      if (uses.startsWith("./")) continue
      expect(uses).toMatch(/@[0-9a-f]{40}$/)
      expect(reference[2]).toMatch(/^v\d+\.\d+\.\d+/)
    }
  })
})
