import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

import { packageTestShards, selectJobs } from "../.github/scripts/select-ci-jobs.mjs"

function selected(files: string[], options: Partial<Parameters<typeof selectJobs>[0]> = {}) {
  return Object.entries(selectJobs({ event: "pull_request", files, ...options })).filter(([, value]) => value).map(([name, value]) => value === true ? name : `${name}=${value}`)
}

describe("CI job selection", () => {
  it.each([
    ["docs/content/docs/index.md", []],
    ["packages/agent/frameworks/package.json", ["agent-frameworks"]],
    ["packages/agent/src/internal/client.ts", ["agent-frameworks"]],
    ["packages/auth/test/fixtures/abilities.ts", ["agent-frameworks"]],
    ["packages/auth/src/AuthPermission.svelte", ["agent-frameworks"]],
    ["packages/auth/test/other.test.ts", []],
    ["packages/content/src/overlay.ts", []],
    ["packages/content/src/index.ts", ["package-exports"]],
    ["packages/content/src/cli.ts", ["package-exports"]],
    ["packages/content/src/markdown-entry.ts", ["package-exports"]],
    ["packages/content/src/operations.ts", []],
    ["packages/ui/src/motion-core.ts", ["package-exports", "registry=compare"]],
    ["packages/vite-hub/src/page/pill.ts", ["package-exports"]],
    ["packages/kv/package.json", ["package-exports"]],
    ["test/consumer/public-package-exports.test.ts", ["package-exports"]],
    [".github/workflows/release.yml", ["workflow-lint"]],
    [".github/workflows/ci.yml", ["schedule-os", "workflow-lint"]],
    ["packages/internal/src/systemd.ts", ["schedule-os"]],
    ["packages/queue/src/providers/postgres.ts", ["service-tests"]],
    ["test/service-tests.mjs", ["service-tests"]],
    ["packages/ui/src/composables/theme.ts", ["registry=compare"]],
    ["packages/ui/registry/items.ts", ["registry", "ui-frameworks"]],
    ["packages/ui/registry/button/react/button.tsx", ["registry=compare", "ui-frameworks"]],
    ["packages/ui/registry/button/svelte/Button.svelte", ["registry=compare", "ui-frameworks"]],
    ["packages/ui/frameworks/parity.mjs", ["ui-frameworks"]],
    ["packages/ui/src/internal/message-scroller-core.ts", ["registry=compare", "ui-frameworks"]],
    ["packages/ui/src/internal/highlight-core.ts", ["registry=compare", "ui-frameworks"]],
    ["packages/ui/src/headless/message-scroller.ts", ["registry=compare", "ui-frameworks"]],
    ["packages/comments/src/client-files.ts", ["ui-frameworks"]],
    ["packages/kit/src/styles/tokens.css", ["console-pixels", "registry=compare", "ui-frameworks", "ui-sdk"]],
    ["patches/@ui-sdk__vue.patch", ["registry", "ui-frameworks", "ui-sdk"]],
    ["playground/console/vite.config.ts", ["console-pixels"]],
  ])("selects for %s: %j", (file, jobs) => {
    expect(selected([file])).toEqual(jobs)
  })

  it("selects the service tests for a test file that reads a service variable", () => {
    const file = "packages/kv/test/lock.test.ts"
    expect(selected([file], { serviceTests: [file] })).toEqual(["service-tests"])
    expect(selected([file])).toEqual([])
  })

  it("selects ui-sdk for a lockfile-only version bump and TLC for a changed spec", () => {
    expect(selected(["pnpm-lock.yaml"], { lockfileDiff: "+  '@ui-sdk/core@0.1.0-beta.26':\n" })).toEqual(["ui-frameworks", "ui-sdk"])
    expect(selected(["pnpm-lock.yaml"], { lockfileDiff: "   '@ui-sdk/core@0.1.0-beta.26':\n" })).toEqual([])
    expect(selected([], { formalSpecs: "queue\n" })).toEqual(["formal"])
  })

  it("selects every job of the full suite, which has the package exports in its consumer contracts", () => {
    const suite = ["agent-frameworks", "formal", "registry", "schedule-os", "service-tests", "ui-frameworks", "ui-sdk", "workflow-lint"]
    expect(selected([], { event: "push", fullSuite: true })).toEqual(suite)
    expect(selected(["packages/ui/src/theme.ts", "packages/kv/package.json", "playground/console/app.vue"], { fullSuite: true })).toEqual(["console-pixels", ...suite])
  })

  it("keeps the hook checks on stacked pull requests that touch them", () => {
    expect(selected(["packages/agent/src/react.ts"], { stacked: true })).toEqual(["agent-frameworks"])
  })

  it("selects only the workflow lint for an unrelated stacked workflow change", () => {
    expect(selected(["packages/kv/package.json", ".github/workflows/ci.yml"], { formalSpecs: "queue", stacked: true })).toEqual(["workflow-lint"])
  })

  it("schedules only affected packages and includes new packages in the last shard", () => {
    expect(packageTestShards([])).toEqual([])
    expect(packageTestShards(["@vite-hub/sync", "@vite-hub/new"])).toEqual([
      { name: "auth and schedule", packages: "@vite-hub/sync" },
      { name: "other packages", packages: "@vite-hub/new" },
    ])
    expect(packageTestShards(["@vite-hub/agent"]).map(shard => shard.testArgs)).toEqual(["--shard=1/2", "--shard=2/2"])
  })

  it("fails when the base ref is missing", () => {
    const run = (base: string) => spawnSync(process.execPath, [fileURLToPath(new URL("../.github/scripts/select-ci-jobs.mjs", import.meta.url))], {
      encoding: "utf8",
      env: { ...process.env, BASE_REF: base, FULL_SUITE: "false", GITHUB_EVENT_NAME: "pull_request", GITHUB_OUTPUT: "", STACKED: "false" },
    })
    for (const base of ["", "refs/heads/vitehub-missing-test"]) {
      const result = run(base)
      expect(result.status).not.toBe(0)
      expect(result.stdout).toBe("")
    }
  })
})
