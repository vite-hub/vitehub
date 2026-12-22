import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { array, boolean, object, optional, parse, pipe, record, string, transform, union, unknown } from "valibot"
import { describe, expect, it } from "vitest"
import { parse as parseYaml } from "yaml"

import { packedWorkspacePackages } from "../packages/internal/test-utils/published-types.ts"
import { agents } from "./consumer/nuxt-primitives/agents.ts"
import { access } from "./consumer/nuxt-primitives/access.ts"
import { content } from "./consumer/nuxt-primitives/content.ts"
import { jobs } from "./consumer/nuxt-primitives/jobs.ts"
import { ops } from "./consumer/nuxt-primitives/ops.ts"
import { storage } from "./consumer/nuxt-primitives/storage.ts"

const workflowSchema = object({ permissions: record(string(), string()), jobs: record(string(), object({
  name: optional(string()),
  permissions: optional(record(string(), string())),
  needs: optional(pipe(union([string(), array(string())]), transform(value => typeof value === "string" ? [value] : value))),
  if: optional(string()),
  steps: array(object({ "name": optional(string()), "if": optional(string()), "run": optional(string()), "env": optional(record(string(), string())), "continue-on-error": optional(boolean()) })),
})) })
const workflow = parse(workflowSchema, parseYaml(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")))
const jobNames = Object.entries(workflow.jobs).filter(([name]) => name !== "ci" && name !== "publish-preview").map(([name]) => name)
const gate = workflow.jobs.ci!

type Attempt = [name: string, attempt: number, conclusion: string | null]

function runGate(
  results: Record<string, { result: string, outputs?: Record<string, string> }>,
  event = "pull_request",
  fullSuite = event !== "pull_request",
  stacked = false,
  attempts: Attempt[] = [["fast checks", 1, "success"], ["ci", 1, null]],
  apiStatus = 0,
) {
  const command = gate.steps.find(step => step.env?.CI_RESULTS)?.run
  if (!command) throw new Error("The ci check must inspect dependency job results")
  const script = `gh() { printf '%s\\n' "$GH_JOBS"; return "$GH_STATUS"; }\n${command}`
  return spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      CI_RESULTS: JSON.stringify(results),
      GITHUB_EVENT_NAME: event,
      FULL_SUITE: String(fullSuite),
      STACKED: String(stacked),
      GH_JOBS: attempts.map(attempt => JSON.stringify(attempt)).join("\n"),
      GH_STATUS: String(apiStatus),
    },
  })
}

const successfulJobs = Object.fromEntries(jobNames.map(name => [name, { result: "success" }]))

describe("CI merge gate", () => {
  it("selects ui-sdk browser checks for a lockfile-only version bump under pipefail", () => {
    const directory = mkdtempSync(join(tmpdir(), "vitehub-ui-sdk-selection-"))
    const command = workflow.jobs["ui-sdk"]?.steps.find(step => step.name === "Select the checks")?.run
    if (!command) throw new Error("The ui-sdk job must select its browser checks")
    try {
      const lockfile = readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8")
      const before = join(directory, "before.yaml")
      const after = join(directory, "after.yaml")
      writeFileSync(before, lockfile)
      const version = lockfile.match(/^ {2}'@ui-sdk\/core@([^(':]+)':$/m)?.[1]
      if (!version) throw new Error("pnpm-lock.yaml must resolve @ui-sdk/core")
      writeFileSync(after, lockfile.replaceAll(version, `${version}-next`))
      const diff = spawnSync("git", ["diff", "--no-index", "--exit-code", "--unified=1000", before, after], { encoding: "utf8" })
      expect(diff.status, diff.stderr).toBe(1)
      expect(diff.stdout.length).toBeGreaterThan(65_536)
      writeFileSync(join(directory, "diff"), diff.stdout)
      writeFileSync(join(directory, "git"), `#!/bin/sh
if [ "$2" = "--name-only" ]; then
  echo pnpm-lock.yaml
else
  cat "$SELECTION_DIFF"
fi
`, { mode: 0o755 })
      const output = join(directory, "output")
      const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, FULL_SUITE: "false", BASE_REF: "origin/main", GITHUB_OUTPUT: output, SELECTION_DIFF: join(directory, "diff") },
      })
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(output, "utf8")).toBe("run=true\n")
    }
    finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("waits for every verification job and runs even when a dependency fails", () => {
    expect(gate.needs?.toSorted()).toEqual(jobNames.toSorted())
    expect(gate.if).toBe("${{ always() }}")
  })

  it("publishes previews without waiting for the gate, under the required check name", () => {
    const publish = workflow.jobs["publish-preview"]
    expect(publish?.name).toBe("publish preview packages")
    expect(publish?.needs).toBeUndefined()
    expect(publish?.if).toBe([
      "${{ !inputs.stacked &&",
      "(github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) }}",
    ].join(" "))
  })

  it.each(["pull_request", "push", "workflow_dispatch"])("accepts successful checks on %s", (event) => {
    const result = runGate(successfulJobs, event)
    expect(result.status, result.stderr).toBe(0)
  })

  const readWorkflow = (name: string) => parseYaml(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"))
  const protectedBases = ["main", "release/**"]
  const skippedOnStacked = [
    "ui-sdk", "ui-frameworks", "registry", "service-tests", "agent-codex-emulator", "consumer-contracts", "consumer-contracts-success", "consumer-nuxt-4-7",
    "codemods-node-22", "dev-start", "docs", "docs-snippets", "docs-demo", "console", "console-pixels", "schedule-os-select", "schedule-os", "schedule-os-success",
    "formal-select", "formal", "contracts-examples", "node-floor", "prepublish-contracts", "verify-providers", "docs-release-gate", "docs-deploy", "docs-demo-deploy", "console-deploy",
  ]
  const stackedJobs = { ...successfulJobs, ...Object.fromEntries(skippedOnStacked.map(name => [name, { result: "skipped" }])) }

  it("runs the shorter suite only through the stacked workflow, whose check names main does not require", () => {
    const ci = parseYaml(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"))
    expect(ci.on.pull_request.branches).toEqual(protectedBases)
    expect(ci.on.workflow_call.inputs.stacked).toMatchObject({ type: "boolean", default: false })
    const stacked = readWorkflow("ci-stacked")
    expect(stacked.on.pull_request).toEqual({ "branches-ignore": protectedBases })
    expect(stacked.jobs).toEqual({ stacked: expect.objectContaining({ name: "stacked", uses: "./.github/workflows/ci.yml", with: { stacked: true } }) })
    expect(Object.keys(stacked.jobs.stacked)).not.toContain("secrets")
    for (const [name, job] of Object.entries(workflow.jobs)) {
      expect(stacked.jobs.stacked.permissions, `GitHub rejects the called workflow unless its caller grants the permissions of ${name}`).toMatchObject(job.permissions ?? {})
    }
    for (const name of ["ui-sdk", "ui-frameworks", "registry", "service-tests", "agent-codex-emulator", "consumer-contracts", "consumer-nuxt-4-7", "codemods-node-22", "dev-start", "docs", "docs-snippets", "docs-demo", "console", "console-pixels", "schedule-os-select", "formal-select"]) {
      expect(workflow.jobs[name]?.if, name).toBe("${{ !inputs.stacked }}")
    }
  })

  it("accepts the jobs a stacked pull request skips only in the stacked workflow", () => {
    const stacked = runGate(stackedJobs, "pull_request", false, true)
    expect(stacked.status, stacked.stderr).toBe(0)
    const normal = runGate(stackedJobs)
    expect(normal.status).not.toBe(0)
    expect(normal.stderr).toContain("docs: skipped")
    for (const name of ["checks", "workflow-lint", "doctor", "contract-tests", "package-tests", "typecheck"]) {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const run = runGate({ ...stackedJobs, [name]: { result } }, "pull_request", false, true)
        expect(run.status, `${name}: ${result}`).not.toBe(0)
      }
    }
    expect(runGate(stackedJobs, "push", true, true).status).not.toBe(0)
  })

  it.each(["package-tests", "consumer-contracts", "schedule-os"])("requires every %s shard through a marker on pushes, where the deploys need it", (name) => {
    const marker = workflow.jobs[`${name}-success`]
    expect(marker?.needs).toContain(name)
    expect(marker?.if).toContain("github.event_name != 'pull_request'")
    expect(marker?.if, "A status function would replace the default success() condition on the shards").not.toMatch(/always|cancelled|failure/)
  })

  it("rejects a partial rerun that leaves a failed shard of an earlier attempt", () => {
    const run = (attempts: Attempt[], apiStatus = 0) => runGate(successfulJobs, "pull_request", false, false, attempts, apiStatus)
    const failed = run([["package tests (a)", 1, "failure"], ["package tests (b)", 1, "failure"], ["package tests (b)", 2, "success"]])
    expect(failed.status).not.toBe(0)
    expect(failed.stderr.trim()).toBe("package tests (a): failure")
    const recovered = run([["package tests (a)", 2, "success"], ["package tests (a)", 1, "failure"], ["ci", 1, "failure"], ["ci", 2, null], ["publish preview packages", 2, "failure"]])
    expect(recovered.status, recovered.stderr).toBe(0)
    for (const conclusion of ["cancelled", "timed_out"]) expect(run([["docs", 1, conclusion]]).status, conclusion).not.toBe(0)
    expect(run([]).status, "An empty job list must not pass").not.toBe(0)
    expect(run([["docs", 1, "success"]], 1).status, "An API failure must not pass").not.toBe(0)
  })

  it("runs docs verification on pull requests before changes can reach production", () => {
    const docs = workflow.jobs.docs
    expect(docs?.if).toBe("${{ !inputs.stacked }}")
    expect(docs?.["continue-on-error"]).not.toBe(true)
    expect(docs?.steps.some(step => step.run === "vp run --filter vitehub-docs test")).toBe(true)
    expect(workflow.jobs.typecheck?.steps.some(step => step.run?.includes("vitehub-docs"))).toBe(true)
  })

  const sites = { docs: "docs-deploy", "docs-demo": "docs-demo-deploy", console: "console-deploy" }

  it.each(Object.entries(sites))("requires successful %s verification and deployment on pushes", (build, deploy) => {
    for (const name of [build, deploy]) {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const run = runGate({ ...successfulJobs, [name]: { result } }, "push")
        expect(run.status, `${name}: ${result}`).not.toBe(0)
        expect(run.stderr).toContain(`${name}: ${result}`)
      }
    }
    expect(runGate({ ...successfulJobs, [deploy]: { result: "skipped" } }).status).toBe(0)
  })

  it("holds the docs deploy without failing main when the registry examples need unreleased packages", () => {
    const held = { ...successfulJobs, "docs-deploy": { result: "skipped" } }
    expect(runGate({ ...held, "docs-release-gate": { result: "success", outputs: { deploy: "false" } } }, "push").status).toBe(0)
    expect(runGate({ ...held, "docs-release-gate": { result: "success", outputs: { deploy: "true" } } }, "push").status).not.toBe(0)
    const published = workflow.jobs["docs-release-gate"]?.steps.find(step => step.env?.REGISTRY_PUBLISHED === "1")
    expect(published?.["continue-on-error"]).toBe(true)
    expect(workflow.jobs["docs-release-gate"]?.needs).toEqual(["registry"])
    expect(workflow.jobs["docs-deploy"]?.if).toContain("needs.docs-release-gate.outputs.deploy == 'true'")
  })

  it.each([
    { first: "success", second: "success", calls: "d1\ndeploy\n", status: 0 },
    { first: "upload", second: "success", calls: "d1\ndeploy\ndeploy\n", status: 0 },
    { first: "upload", second: "upload", calls: "d1\ndeploy\ndeploy\n", status: 7 },
    { first: "other", second: "success", calls: "d1\ndeploy\n", status: 7 },
    { first: "after-upload", second: "success", calls: "d1\ndeploy\n", status: 7 },
  ])("deploys docs after a $first response followed by $second, with status $status", ({ first, second, calls, status }) => {
    const command = workflow.jobs["docs-deploy"]?.steps.find(step => step.name === "Deploy vitehub.dev")?.run
    if (!command) throw new Error("The docs deploy job must deploy the Worker")
    const directory = mkdtempSync(join(tmpdir(), "vitehub-docs-deploy-"))
    try {
      const bin = join(directory, "node_modules", ".bin")
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, "wrangler"), `#!/bin/bash
echo "$1" >> calls
if [[ "$1" == d1 ]]; then exit 0; fi
if [[ -f attempted ]]; then
  outcome=$SECOND_DEPLOY
else
  touch attempted
  outcome=$FIRST_DEPLOY
fi
if [[ "$outcome" == success ]]; then exit 0; fi
if [[ "$outcome" == upload || "$outcome" == after-upload ]]; then echo 'Asset upload failed. Retrying... 5 of 5 attempts.'; fi
if [[ "$outcome" == after-upload ]]; then echo 'Success! Uploaded 668 files'; fi
echo 'Received a malformed response from the API' >&2
exit 7
`, { mode: 0o755 })
      const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], {
        cwd: directory,
        encoding: "utf8",
        env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: "test", CLOUDFLARE_API_TOKEN: "test", FIRST_DEPLOY: first, SECOND_DEPLOY: second },
      })
      expect(run.status, run.stdout + run.stderr).toBe(status)
      expect(readFileSync(join(directory, "calls"), "utf8")).toBe(calls)
    }
    finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("reads current pixel acceptance on every rerun and fails closed on API errors", () => {
    const directory = mkdtempSync(join(tmpdir(), "vitehub-console-pixels-"))
    const pixels = workflow.jobs["console-pixels"]
    expect(pixels?.permissions).toEqual({ contents: "read", "pull-requests": "read" })
    const compare = pixels?.steps.find(step => step.name === "Compare")
    if (!compare?.run) throw new Error("The pixel job must compare captures")
    const run = (accepted: boolean, apiStatus = "0") => spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", compare.run!], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        GITHUB_OUTPUT: join(directory, "output"),
        GITHUB_REPOSITORY: "vite-hub/vitehub",
        PR_NUMBER: "4593",
        RUNNER_TEMP: directory,
        EXPECTED: "false",
        LIVE_EXPECTED: String(accepted),
        API_STATUS: apiStatus,
      },
    })
    try {
      writeFileSync(join(directory, "gh"), '#!/bin/sh\n[ "$1" = "api" ] && [ "$2" = "repos/vite-hub/vitehub/pulls/4593" ] || exit 2\nprintf "%s\\n" "$LIVE_EXPECTED"\nexit "$API_STATUS"\n')
      writeFileSync(join(directory, "node"), "#!/bin/sh\nexit 1\n")
      for (const name of ["gh", "node"]) chmodSync(join(directory, name), 0o755)
      expect(run(false).status).toBe(1)
      const added = run(true)
      expect(added.status, added.stderr).toBe(0)
      expect(added.stdout).toContain("::warning::")
      expect(run(false).status, "Removing acceptance must reject the same shots again").toBe(1)
      expect(run(true, "1").status, "An API failure must not accept changes").not.toBe(0)
    }
    finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("rejects a stale Console with the same entry script, including workflow reruns", () => {
    const directory = mkdtempSync(join(tmpdir(), "vitehub-console-deploy-"))
    const output = join(directory, "packages/vite-hub/.vitehub/console-account")
    const live = join(directory, "live.html")
    const identify = workflow.jobs.console?.steps.find(step => step.name === "Identify Console build")?.run
    const check = workflow.jobs["console-deploy"]?.steps.find(step => step.name === "Check the live site")?.run
    if (!check) throw new Error("The Console deployment must check the live site")
    const html = '<html><head><script type="module" src="/assets/console-unchanged.js"></script></head></html>'
    const run = (command: string, attempt: string, curlStatus = "0") => spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, GITHUB_SHA: "same-commit", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: attempt, LIVE_HTML: live, CURL_STATUS: curlStatus },
    })
    try {
      mkdirSync(output, { recursive: true })
      for (const [name, contents] of Object.entries({ curl: '#!/bin/sh\ncat "$LIVE_HTML"\nexit "$CURL_STATUS"\n', sleep: "#!/bin/sh\nexit 0\n" })) {
        const path = join(directory, name)
        writeFileSync(path, contents)
        chmodSync(path, 0o755)
      }
      for (const attempt of ["1", "2"]) {
        writeFileSync(join(output, "index.html"), html)
        if (identify) {
          const result = run(identify, attempt)
          expect(result.status, result.stderr).toBe(0)
        }
        if (attempt === "1") writeFileSync(live, readFileSync(join(output, "index.html")))
      }

      const stale = run(check, "2")
      expect(stale.status, "An older deployment with an unchanged entry must fail").not.toBe(0)
      expect(stale.stderr).toContain("does not serve this build")

      writeFileSync(live, readFileSync(join(output, "index.html")))
      const current = run(check, "2")
      expect(current.status, current.stderr).toBe(0)
      expect(run(check, "2", "22").status, "An unsuccessful HTTP response must fail even with the expected marker").not.toBe(0)
    }
    finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("accepts the reused build when only the Console deploy job is rerun, and rejects a build of another run", () => {
    const directory = mkdtempSync(join(tmpdir(), "vitehub-console-deploy-rerun-"))
    const output = join(directory, "packages/vite-hub/.vitehub/console-account")
    const live = join(directory, "live.html")
    const identify = workflow.jobs.console?.steps.find(step => step.name === "Identify Console build")?.run
    const check = workflow.jobs["console-deploy"]?.steps.find(step => step.name === "Check the live site")?.run
    if (!identify || !check) throw new Error("The Console build must mark its output and the deployment must check the live site")
    const run = (command: string, runId: string, attempt: string) => spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, GITHUB_SHA: "same-commit", GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, LIVE_HTML: live, CURL_STATUS: "0" },
    })
    try {
      mkdirSync(output, { recursive: true })
      for (const [name, contents] of Object.entries({ curl: '#!/bin/sh\ncat "$LIVE_HTML"\nexit "$CURL_STATUS"\n', sleep: "#!/bin/sh\nexit 0\n" })) {
        const path = join(directory, name)
        writeFileSync(path, contents)
        chmodSync(path, 0o755)
      }
      writeFileSync(join(output, "index.html"), "<html><head></head></html>")
      expect(run(identify, "123", "1").status).toBe(0)
      writeFileSync(live, readFileSync(join(output, "index.html")))
      const rerun = run(check, "123", "2")
      expect(rerun.status, rerun.stderr).toBe(0)

      const otherRun = run(check, "456", "1")
      expect(otherRun.status, "A build of another run must fail even when the site serves it").not.toBe(0)
      expect(otherRun.stderr).toContain("no deployment marker for this commit and run")
    }
    finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each(["push", "workflow_dispatch"])("rejects a partial package test rerun with failed shards on %s", (event) => {
    const result = runGate({
      ...successfulJobs,
      "package-tests": { result: "success" },
      "package-tests-success": { result: "skipped" },
    }, event)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("package-tests-success: skipped")
  })

  it("rejects a partial consumer test rerun with a failed matrix shard", () => {
    const result = runGate({
      ...successfulJobs,
      "consumer-contracts": { result: "success" },
      "consumer-contracts-success": { result: "skipped" },
    }, "push")
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("consumer-contracts-success: skipped")
  })

  const pullRequestJobs = [
    "checks",
    "schedule-os-select",
    "formal-select",
    "workflow-lint",
    "doctor",
    "contract-tests",
    "package-tests",
    "typecheck",
    "ui-sdk",
    "ui-frameworks",
    "registry",
    "service-tests",
    "agent-codex-emulator",
    "consumer-contracts",
    "consumer-nuxt-4-7",
    "codemods-node-22",
    "dev-start",
    "docs",
    "docs-snippets",
    "docs-demo",
    "console",
    "console-pixels",
  ]

  it("accepts the checks intentionally skipped on pull requests", () => {
    const results = Object.fromEntries(jobNames.map(name => [name, {
      result: [...pullRequestJobs, "contracts-examples"].includes(name) ? "success" : "skipped",
    }]))
    const skipped = runGate(results)
    expect(skipped.status, skipped.stderr || skipped.stdout).toBe(0)
    expect(runGate(results, "push").status).not.toBe(0)
  })

  it("requires formal verification when formal-select selects specs", () => {
    const result = runGate({
      ...successfulJobs,
      "formal-select": { result: "success", outputs: { run: "true" } },
      formal: { result: "skipped" },
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("formal: skipped")
  })

  it("fails formal selection when the base ref is missing", () => {
    const command = workflow.jobs["formal-select"]?.steps.find(step => step.name === "Select the specs")?.run
    if (!command) throw new Error("formal-select must select the specs")
    const output = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], {
      encoding: "utf8",
      env: { ...process.env, FULL_SUITE: "false", BASE_REF: "refs/heads/vitehub-formal-missing-test", GITHUB_OUTPUT: "/dev/stdout" },
    })
    expect(output.status).toBe(1)
    expect(output.stderr).toContain("git merge-base")
    expect(output.stdout).not.toContain("run=false")
  })

  it.each(["node-floor", "prepublish-contracts"])("requires %s on pushes, manual dispatches and repair-main pull requests", (name) => {
    const results = { ...successfulJobs, [name]: { result: "skipped" } }
    expect(runGate(results, "pull_request").status).toBe(0)
    expect(runGate(results, "push").status).not.toBe(0)
    expect(runGate(results, "workflow_dispatch").status).not.toBe(0)
    expect(runGate(results, "pull_request", true).status).not.toBe(0)
  })

  it.each([
    ["packages/rate-limit/src/discovery.ts", "true"],
    ["packages/workspace/src/index.ts", "true"],
    ["packages/vite-hub/src/plugins.ts", "true"],
    ["pnpm-lock.yaml", "true"],
    ["scripts/bench/dev-start.mjs", "true"],
    ["docs/app/app.vue", "false"],
    ["packages/codemods/src/cli.ts", "false"],
  ])("selects the dev-start budget for %s: %s", (file, run) => {
    const command = workflow.jobs["dev-start"]?.steps.find(step => step.name === "Select the check")?.run
    if (!command) throw new Error("dev-start must select its check")
    const directory = mkdtempSync(join(tmpdir(), "vitehub-dev-start-selection-"))
    try {
      const bin = join(directory, "bin")
      mkdirSync(bin)
      writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\0' "$CHANGED_FILE"\n`)
      chmodSync(join(bin, "git"), 0o755)
      const output = join(directory, "output")
      const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        encoding: "utf8",
        env: { ...process.env, BASE_REF: "origin/main", CHANGED_FILE: file, EVENT_NAME: "pull_request", GITHUB_OUTPUT: output, PATH: `${bin}:${process.env.PATH}` },
      })
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(output, "utf8")).toBe(`run=${run}\n`)
    }
    finally {
      rmSync(directory, { force: true, recursive: true })
    }
  })

  it("selects consumer contracts for harness files, shared build inputs, and every packed package", async () => {
    const command = workflow.jobs["consumer-contracts"]?.steps.find(step => step.name === "Select the check")?.run
    if (!command) throw new Error("consumer-contracts must select itself")
    expect(workflow.jobs["consumer-nuxt-4-7"]?.steps.find(step => step.name === "Select the check")?.run).toBe(command)
    const paths = new Set(command.split(/\s+/))
    const repoRoot = fileURLToPath(new URL("..", import.meta.url))
    const rows = [...storage, ...jobs, ...agents, ...content, ...access, ...ops]
    const packed = await packedWorkspacePackages(repoRoot, ["vite-hub", ...rows.flatMap(row => row.packages.map(name => name.slice("@vite-hub/".length)))])
    const harness = [
      "test/consumer/nuxt-primitives",
      "test/consumer/nuxt-primitives.test.ts",
      "test/consumer/packed-app.ts",
      "test/consumer/vitest.config.ts",
      "test/layers.ts",
      "test/utils/release-artifacts.ts",
    ]
    const buildInputs = ["packages/internal", "packages/ui/src"]
    expect([...harness, ...buildInputs, ...packed.map(name => `packages/${name}`)].filter(path => !paths.has(path))).toEqual([])
    expect(command).toContain('if [ "$FULL_SUITE" = "true" ]; then')
  })

  it.each(["consumer-contracts", "consumer-nuxt-4-7", "docs", "docs-snippets", "docs-demo", "console"])("skips every later step of %s when it does not select itself", (name) => {
    const steps = workflow.jobs[name]?.steps ?? []
    const select = steps.findIndex(step => step.run?.includes("run=false"))
    expect(select).toBeGreaterThanOrEqual(0)
    const selectedOrPushOnly = /steps\.changed\.outputs\.run == 'true'|github\.event_name == 'push'/
    for (const step of steps.slice(select + 1)) expect(step.if, step.name ?? step.run).toMatch(selectedOrPushOnly)
  })

  it("gives the Doctor scan of main the name of the pull request check", () => {
    const main = readWorkflow("doctor")
    expect(main.on).toEqual({ push: { branches: ["main"] } })
    expect(main.jobs.doctor.name).toBe(workflow.jobs.doctor?.name ?? "doctor")
  })

  it.each(["push", "workflow_dispatch"])("accepts the Doctor job skipped on %s", (event) => {
    expect(runGate({ ...successfulJobs, doctor: { result: "skipped" } }, event).status).toBe(0)
  })

  it("runs Doctor on the lines that a pull request changes", () => {
    const doctor = workflow.jobs.doctor
    const step = doctor?.steps.find(item => item.run?.includes("doctor:typescript"))
    expect(doctor?.if).toBe("${{ github.event_name == 'pull_request' }}")
    expect(step?.env?.VITE_DOCTOR_SINCE).toBe("${{ github.event.pull_request.base.sha }}")
    expect(step?.run).toContain("--format agent")
  })

  it("rejects the push-only checks skipped on a repair-main pull request", () => {
    const results = Object.fromEntries(jobNames.map(name => [name, {
      result: pullRequestJobs.includes(name) ? "success" : "skipped",
    }]))
    const result = runGate({ ...results, "docs-deploy": { result: "skipped" } }, "pull_request", true)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("contracts-examples: skipped")
    expect(result.stderr).toContain("node-floor: skipped")
    expect(result.stderr).toContain("prepublish-contracts: skipped")
  })

  it.each(pullRequestJobs)("rejects a skipped %s on pull requests", (name) => {
    expect(runGate({ ...successfulJobs, [name]: { result: "skipped" } }).status).not.toBe(0)
  })

  it.each(jobNames)("rejects a failed or cancelled %s job", (name) => {
    for (const result of ["failure", "cancelled"]) {
      expect(runGate({ ...successfulJobs, [name]: { result } }).status).not.toBe(0)
    }
  })

  it.each(["checks", "workflow-lint", "contracts-examples", "package-tests", "package-tests-success"])("rejects skipped required job %s", (name) => {
    const event = name === "checks" || name === "workflow-lint" ? "pull_request" : "push"
    expect(runGate({ ...successfulJobs, [name]: { result: "skipped" } }, event).status).not.toBe(0)
  })

  it("requires new verification jobs to succeed unless explicitly allowed to skip", () => {
    const result = runGate({ ...successfulJobs, "new-verification": { result: "skipped" } })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("new-verification: skipped")
  })
})

describe("live smoke deployment gate", () => {
  const liveSmokeSource = parseYaml(readFileSync(new URL("../.github/workflows/live-smoke.yml", import.meta.url), "utf8"))
  const liveSmoke = parse(workflowSchema, liveSmokeSource)
  const liveSmokeCheckouts = parse(object({ jobs: record(string(), object({ steps: array(object({
    uses: optional(string()),
    with: optional(record(string(), unknown())),
  })) })) }), liveSmokeSource)

  it("tests the newest main commit with successful CI before building and deploying", () => {
    const setup = liveSmoke.jobs["setup-cloudflare"]
    expect(setup?.permissions).toEqual({ actions: "read", contents: "read" })
    expect(liveSmoke.jobs["live-smoke"]?.needs).toEqual(["setup-cloudflare"])
    const command = setup?.steps[0]?.run
    if (!command) throw new Error("Live smoke must pick a green main commit before it checks out code")
    expect(command).toContain("actions/workflows/ci.yml/runs")
    expect(command).toContain("-f branch=main -f event=push -f status=success")
    expect(setup?.steps[0]?.env?.MAX_CI_AGE_HOURS).toBe("48")
    const directory = mkdtempSync(join(tmpdir(), "vitehub-live-ci-gate-"))
    writeFileSync(join(directory, "gh"), `#!/bin/sh
printf "%s\\n" "$*" >> "$GH_CALLS"
case "$2" in
  */actions/workflows/ci.yml/runs) printf "%s" "$GREEN_RUN"; exit "$RUNS_API_STATUS" ;;
  */compare/*) printf "%s\\n" "$COMPARE_STATUS"; exit "$COMPARE_API_STATUS" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
    const run = (overrides: Record<string, string>) => {
      const env = {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        GH_CALLS: join(directory, "calls"),
        GITHUB_OUTPUT: join(directory, "output"),
        GITHUB_STEP_SUMMARY: join(directory, "summary"),
        GITHUB_REF: "refs/heads/main",
        GITHUB_REPOSITORY: "vite-hub/vitehub",
        MAX_CI_AGE_HOURS: "48",
        GREEN_RUN: "green-sha https://github.com/vite-hub/vitehub/actions/runs/1\n",
        RUNS_API_STATUS: "0",
        COMPARE_STATUS: "ahead",
        COMPARE_API_STATUS: "0",
        ...overrides,
      }
      for (const file of [env.GH_CALLS, env.GITHUB_OUTPUT]) writeFileSync(file, "")
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", command], { encoding: "utf8", env })
      return { ...result, calls: readFileSync(env.GH_CALLS, "utf8"), output: readFileSync(env.GITHUB_OUTPUT, "utf8") }
    }
    try {
      for (const position of ["ahead", "identical"]) {
        const result = run({ COMPARE_STATUS: position })
        expect(result.status, result.stdout + result.stderr).toBe(0)
        expect(result.output).toBe("sha=green-sha\n")
        expect(result.calls).toContain("repos/vite-hub/vitehub/compare/green-sha...main")
      }
      const since = /created=>=(\S+)/.exec(run({}).calls)?.[1]
      const age = Date.now() - Date.parse(since ?? "")
      expect(age).toBeGreaterThan(47.9 * 3_600_000)
      expect(age).toBeLessThan(48.1 * 3_600_000)

      const failures = {
        "a ref other than main": { GITHUB_REF: "refs/heads/feature" },
        "no green run in the window": { GREEN_RUN: "" },
        "an unavailable runs API": { RUNS_API_STATUS: "1" },
        "a green commit that main no longer contains": { COMPARE_STATUS: "diverged" },
        "an unavailable compare API": { COMPARE_API_STATUS: "1" },
      }
      for (const [name, overrides] of Object.entries(failures)) {
        const result = run(overrides)
        expect(result.status, name).not.toBe(0)
        expect(result.output, name).toBe("")
      }
    }
    finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("checks out the picked commit in every job that runs repository code", () => {
    const checkoutRef = (job: string) => liveSmokeCheckouts.jobs[job]?.steps.find(step => step.uses?.startsWith("actions/checkout@"))?.with?.ref
    expect(checkoutRef("setup-cloudflare")).toBe("${{ steps.green.outputs.sha }}")
    expect(checkoutRef("live-smoke")).toBe("${{ needs.setup-cloudflare.outputs.sha }}")
    expect(checkoutRef("report-live-smoke")).toBe("${{ needs.setup-cloudflare.outputs.sha }}")
  })
})
