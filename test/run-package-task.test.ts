import { execFile, spawn } from "node:child_process"
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { afterEach, describe, expect, it } from "vitest"

const execFileAsync = promisify(execFile)
const repoRoot = resolve(import.meta.dirname, "..")
const runner = join(repoRoot, "test/run-package-task.mjs")
const fixtureRoot = join(repoRoot, "test/fixtures/package-task-workspace")
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function tempFile(name: string) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-package-task-"))
  roots.push(root)
  return join(root, name)
}

async function runFixture(packages: string[], env: NodeJS.ProcessEnv = {}) {
  const log = await tempFile("events.log")
  const summary = await tempFile("summary.md")
  await writeFile(log, "")
  await writeFile(summary, "")

  try {
    const args = [
      runner,
      "test",
      "--workspace",
      fixtureRoot,
      "--packages",
      packages.join(","),
      "--max-parallel",
      "2",
    ]
    const result = await execFileAsync(process.execPath, args, {
      cwd: fixtureRoot,
      timeout: 45_000,
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: summary,
        VITEHUB_FIXTURE_LOG: log,
        ...env,
      },
    })
    return { ...result, code: 0, log: await readFile(log, "utf8"), summary: await readFile(summary, "utf8") }
  }
  catch (error) {
    const failure = error as Error & { code: number, stderr: string, stdout: string }
    return { code: failure.code, stderr: failure.stderr, stdout: failure.stdout, log: await readFile(log, "utf8"), summary: await readFile(summary, "utf8") }
  }
}

async function runAffected(changedFiles: string[], args: string[] = ["--list"], baseFiles: Record<string, string> = {}) {
  const workspace = await tempFile("workspace")
  await cp(fixtureRoot, workspace, { recursive: true })
  for (const [file, contents] of Object.entries(baseFiles)) {
    await mkdir(join(workspace, file, ".."), { recursive: true })
    await writeFile(join(workspace, file), contents)
  }
  const git = (...gitArgs: string[]) => execFileAsync("git", ["-c", "user.name=CI", "-c", "user.email=ci@example.com", ...gitArgs], { cwd: workspace })
  await git("init", "--quiet", "--initial-branch=main")
  await git("add", ".")
  await git("commit", "--quiet", "-m", "base")
  for (const file of changedFiles) {
    await mkdir(join(workspace, file, ".."), { recursive: true })
    await writeFile(join(workspace, file), "changed\n")
  }
  await git("add", ".")
  await git("commit", "--quiet", "-m", "change")
  const result = await execFileAsync(process.execPath, [runner, "test", "--workspace", workspace, "--affected", "HEAD~1", ...args], {
    cwd: workspace,
    timeout: 45_000,
  })
  return result.stdout.trim()
}

describe("package task runner", { timeout: 60_000 }, () => {
  it.each([
    {
      files: ["packages/core/src/index.ts"],
      packages: "@fixture/app,@fixture/core,@vite-hub/env,@vite-hub/markdown-template",
    },
    { files: ["packages/left/src/index.ts"], packages: "@fixture/app,@vite-hub/env" },
    { files: ["packages/other/README.md", "docs/guide.md"], packages: "@vite-hub/runtime" },
    { files: ["docs/guide.md", ".github/workflows/ci.yml", "test/contracts.test.ts", "AGENTS.md"], packages: "" },
    {
      files: ["pnpm-lock.yaml"],
      packages: "@fixture/app,@fixture/core,@fixture/interrupt,@fixture/serial-a,@fixture/serial-b,@vite-hub/env,@vite-hub/markdown-template,@vite-hub/runtime",
    },
  ])("selects the packages that $files change, with their dependents", async ({ files, packages }) => {
    expect(await runAffected(files)).toBe(packages)
  })

  it("selects a package whose tests change, without its dependents", async () => {
    expect(await runAffected(["packages/core/test/index.test.ts"])).toBe("@fixture/core")
  })

  it("selects a package whose tests read the changed test file, and the dependents of a package whose config does", async () => {
    const readers = {
      "packages/other/test/shared.test.ts": 'import "../../core/test/helper.ts"\n',
      "packages/left/vitest.config.ts": 'export default "../other/test/shared.test.ts"\n',
    }
    expect(await runAffected(["packages/core/test/helper.ts"], ["--list"], readers)).toBe("@fixture/app,@fixture/core,@vite-hub/env,@vite-hub/runtime")
  })

  it("keeps a shard selection when it selects changed packages", async () => {
    expect(await runAffected(["packages/core/src/index.ts"], ["--exclude", "@fixture/app", "--list"]))
      .toBe("@fixture/core,@vite-hub/env,@vite-hub/markdown-template")
    expect(await runAffected(["packages/core/src/index.ts"], ["--packages", "@vite-hub/runtime", "--list"])).toBe("")
  })

  it("passes without running a package when no package changed", async () => {
    expect(await runAffected(["docs/guide.md"], [])).toBe("No package changed since HEAD~1 defines test.")
  })

  it.each([
    { args: ["nonexistent-task"], code: 1, message: "No workspace packages define task: nonexistent-task" },
    { args: ["test", "--packages", ", ,"], code: 2, message: "--packages must name at least one package" },
    { args: ["test", "--exclude", ", ,"], code: 2, message: "--exclude must name at least one package" },
    { args: ["test", "--packages", "@fixture/core", "--exclude", "@fixture/app"], code: 2, message: "--packages and --exclude cannot be combined" },
    { args: ["test", "--exclude", "@fixture/renamed"], code: 1, message: "Unknown workspace package: @fixture/renamed" },
  ])("fails before running packages for invalid selection $args", async ({ args, code, message }) => {
    await expect(execFileAsync(process.execPath, [runner, ...args, "--workspace", fixtureRoot], {
      cwd: fixtureRoot,
    })).rejects.toMatchObject({ code, stdout: "", stderr: expect.stringContaining(message) })
  })

  it.each([
    { buildPrefix: "", builds: '["pack","shared"]\n["pack","compound"]\n' },
    { buildPrefix: "vp run -t @fixture/compound#build && ", builds: '["pack","shared"]\n["pack","compound"]\n' },
    { buildPrefix: "vp run --cache -t @fixture/compound#build && ", builds: '["pack","shared"]\n["pack","compound"]\n' },
    {
      buildPrefix: "vp run -t @fixture/shared#build && vp run -t @fixture/compound#build && ",
      builds: '["pack","shared"]\n["pack","compound"]\n',
    },
    {
      buildPrefix: "vp run -t @fixture/tool#build && vp run -t @fixture/compound#build && ",
      builds: '["pack","shared"]\n["pack","compound"]\n["pack","tool"]\n',
    },
  ])("runs all test commands without replaying completed builds: $buildPrefix", async ({ buildPrefix, builds }) => {
    const log = await tempFile("events.log")
    const workspace = join(log, "..")
    const packageDir = join(workspace, "packages/compound")
    const binDir = join(workspace, "node_modules/.bin")
    await mkdir(packageDir, { recursive: true })
    await mkdir(binDir, { recursive: true })
    await writeFile(join(workspace, "package.json"), JSON.stringify({ private: true, packageManager: "pnpm@10.33.0" }))
    await writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n")
    await writeFile(join(packageDir, "package.json"), JSON.stringify({
      name: "@fixture/compound",
      dependencies: { "@fixture/shared": "workspace:*" },
      scripts: { build: "vp pack compound", test: `${buildPrefix}vp test && vp test --config workerd.config.ts` },
    }))
    const sharedDir = join(workspace, "packages/shared")
    await mkdir(sharedDir, { recursive: true })
    await writeFile(join(sharedDir, "package.json"), JSON.stringify({
      name: "@fixture/shared",
      scripts: { build: "vp pack shared" },
    }))
    const toolDir = join(workspace, "packages/tool")
    await mkdir(toolDir, { recursive: true })
    await writeFile(join(toolDir, "package.json"), JSON.stringify({
      name: "@fixture/tool",
      dependencies: { "@fixture/compound": "workspace:*" },
      scripts: { build: "vp pack tool" },
    }))
    const fakeVp = join(binDir, "vp")
    await writeFile(fakeVp, [
      "#!/usr/bin/env node",
      'const { appendFileSync } = require("node:fs")',
      'appendFileSync(process.env.VITEHUB_FIXTURE_LOG, JSON.stringify(process.argv.slice(2)) + "\\n")',
      'if (process.argv.includes("--config")) process.exitCode = 7',
    ].join("\n"))
    await chmod(fakeVp, 0o755)
    await writeFile(`${fakeVp}.cmd`, `@node "${fakeVp}" %*`)

    const result = await execFileAsync(process.execPath, [runner, "test", "--workspace", workspace], {
      env: { ...process.env, VITEHUB_FIXTURE_LOG: log },
      timeout: 45_000,
    }).then(result => ({ ...result, code: 0 }), (error: Error & { code: number, stdout: string }) => error)

    expect(result.code, result.stdout).toBe(7)
    expect(await readFile(log, "utf8")).toBe(`${builds}["test"]\n["test","--config","workerd.config.ts"]\n`)
    expect(result.stdout).toContain("FAIL @fixture/compound")
  })

  it("builds through the Vite+ task cache without concurrent writers, and passes the test arguments to each test command", async () => {
    const log = await tempFile("events.log")
    const workspace = join(log, "..")
    const binDir = join(workspace, "node_modules/.bin")
    await mkdir(binDir, { recursive: true })
    await writeFile(join(workspace, "package.json"), JSON.stringify({ private: true, packageManager: "pnpm@10.33.0" }))
    await writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n")
    for (const [name, manifest] of Object.entries({
      shared: { name: "@fixture/shared", scripts: { build: "vp pack shared" } },
      sibling: { name: "@fixture/sibling", scripts: { build: "vp pack sibling" } },
      app: { name: "@fixture/app", dependencies: { "@fixture/shared": "workspace:*", "@fixture/sibling": "workspace:*" }, scripts: { build: "vp pack app", test: "vp test && vp test --config workerd.config.ts" } },
    })) {
      await mkdir(join(workspace, "packages", name), { recursive: true })
      await writeFile(join(workspace, "packages", name, "package.json"), JSON.stringify(manifest))
    }
    const fakeVp = join(binDir, "vp")
    await writeFile(fakeVp, [
      "#!/usr/bin/env node",
      'const fs = require("node:fs")',
      'const log = process.env.VITEHUB_FIXTURE_LOG',
      'const lock = log + ".lock"',
      'const cached = process.argv.includes("--cache")',
      'if (cached) fs.writeFileSync(lock, "", { flag: "wx" })',
      'fs.appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n")',
      'if (cached) setTimeout(() => fs.unlinkSync(lock), 500)',
    ].join("\n"))
    await chmod(fakeVp, 0o755)
    await writeFile(`${fakeVp}.cmd`, `@node "${fakeVp}" %*`)

    await execFileAsync(process.execPath, [runner, "test", "--cache", "--packages", "@fixture/app", "--test-args", "--shard=1/2 --bail=1", "--workspace", workspace], {
      env: { ...process.env, VITEHUB_FIXTURE_LOG: log },
      timeout: 45_000,
    })

    expect(await readFile(log, "utf8")).toBe([
      '["run","--cache","--filter","@fixture/shared","build"]',
      '["run","--cache","--filter","@fixture/sibling","build"]',
      '["run","--cache","--filter","@fixture/app","build"]',
      '["test","--shard=1/2","--bail=1"]',
      '["test","--shard=1/2","--bail=1","--config","workerd.config.ts"]',
      "",
    ].join("\n"))
  })

  it("aggregates independent failures, skips dependents, and builds the diamond once", async () => {
    const result = await runFixture(
      ["@fixture/app", "@fixture/core", "@vite-hub/env", "@vite-hub/markdown-template", "@vite-hub/runtime"],
      {
        VITEHUB_FIXTURE_TEST_BARRIER: "@vite-hub/env,@vite-hub/markdown-template",
        VITEHUB_FIXTURE_FAILURES: "@vite-hub/env=3,@vite-hub/markdown-template=7",
      },
    )

    expect(result.code).toBe(1)
    expect(result.stdout).toContain("FAIL @vite-hub/env")
    expect(result.stdout).toContain("FAIL @vite-hub/markdown-template")
    expect(result.stdout).toContain("SKIP @fixture/app")
    expect(result.summary).toContain("| @vite-hub/env | passed | failed (exit 3) |")
    expect(result.summary).toContain("| @vite-hub/markdown-template | passed | failed (exit 7) |")
    expect(result.summary).toContain("| @fixture/app | passed | skipped")

    const events = result.log.trim().split("\n")
    for (const name of ["@fixture/app", "@fixture/core", "@vite-hub/env", "@vite-hub/markdown-template", "@vite-hub/runtime"]) {
      expect(events.filter(event => event === `build:start:${name}`)).toHaveLength(1)
    }
    expect(events).not.toContain("test:start:@fixture/app")
    const lastStart = Math.max(
      events.indexOf("test:start:@vite-hub/env"),
      events.indexOf("test:start:@vite-hub/markdown-template"),
    )
    const firstEnd = Math.min(
      events.indexOf("test:end:@vite-hub/env"),
      events.indexOf("test:end:@vite-hub/markdown-template"),
    )
    expect(lastStart).toBeLessThan(firstEnd)

    const rows = result.stdout.split("\n").filter(line => /^(?:PASS|FAIL|SKIP) @(?:fixture|vite-hub)\//.test(line))
    expect(rows.map(row => row.split(" ")[1])).toEqual([
      "@fixture/app",
      "@fixture/core",
      "@vite-hub/env",
      "@vite-hub/markdown-template",
      "@vite-hub/runtime",
    ])
  })

  it("runs every package except the excluded ones", async () => {
    const log = await tempFile("events.log")
    await writeFile(log, "")
    const result = await execFileAsync(process.execPath, [
      runner,
      "test",
      "--workspace",
      fixtureRoot,
      "--exclude",
      "@fixture/app,@fixture/interrupt,@fixture/serial-a,@fixture/serial-b",
    ], { cwd: fixtureRoot, timeout: 45_000, env: { ...process.env, VITEHUB_FIXTURE_LOG: log } })

    const rows = result.stdout.split("\n").filter(line => /^(?:PASS|FAIL|SKIP) @(?:fixture|vite-hub)\//.test(line))
    expect(rows).toEqual([
      "PASS @fixture/core (build: passed, test: passed)",
      "PASS @vite-hub/env (build: passed, test: passed)",
      "PASS @vite-hub/markdown-template (build: passed, test: passed)",
      "PASS @vite-hub/runtime (build: passed, test: passed)",
    ])
    expect(await readFile(log, "utf8")).not.toContain("test:start:@fixture/app")
  })

  it("builds independent packages together and keeps tests outside the safe allowlist serial", async () => {
    const result = await runFixture(["@fixture/serial-a", "@fixture/serial-b"], { VITEHUB_FIXTURE_DELAY: "1000" })

    expect(result.code).toBe(0)
    const events = result.log.trim().split("\n")
    expect(events.slice(0, 2).sort()).toEqual(["build:start:@fixture/serial-a", "build:start:@fixture/serial-b"])
    expect(events.slice(4)).toEqual([
      "test:start:@fixture/serial-a",
      "test:end:@fixture/serial-a",
      "test:start:@fixture/serial-b",
      "test:end:@fixture/serial-b",
    ])
  })

  it("skips a package test and its dependents after its build fails", async () => {
    const result = await runFixture(
      ["@fixture/app", "@vite-hub/env"],
      { VITEHUB_FIXTURE_BUILD_FAILURES: "@vite-hub/env=5" },
    )

    expect(result.code).toBe(5)
    expect(result.summary).toContain("| @vite-hub/env | failed (exit 5) | skipped: build did not pass |")
    expect(result.summary).toContain("| @fixture/app | skipped: dependency @vite-hub/env did not pass | skipped: build did not pass |")
    expect(result.log).not.toContain("test:start:@vite-hub/env")
    expect(result.log).not.toContain("test:start:@fixture/app")
  })

  it("propagates a package signal as the aggregate exit status", async () => {
    const result = await runFixture(["@vite-hub/runtime"], { VITEHUB_FIXTURE_SIGNALS: "@vite-hub/runtime" })

    expect(result.code).toBe(143)
    expect(result.stdout).toContain("failed (exit 143)")
  })

  it("forwards interruption to the active package and stops scheduling", async () => {
    const log = await tempFile("interrupt.log")
    await writeFile(log, "")
    const child = spawn(process.execPath, [
      runner,
      "test",
      "--workspace",
      fixtureRoot,
      "--packages",
      "@fixture/interrupt,@fixture/serial-a",
    ], {
      cwd: fixtureRoot,
      env: { ...process.env, VITEHUB_FIXTURE_DELAY: "10000", VITEHUB_FIXTURE_LOG: log },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 20_000,
    })
    const exited = new Promise<number | null>(resolve => child.on("close", resolve))
    let stdout = ""
    child.stdout.on("data", chunk => stdout += chunk)

    try {
      await expect.poll(async () => readFile(log, "utf8"), { timeout: 10_000 }).toContain("build:start:@fixture/interrupt")
      child.kill("SIGTERM")
      const code = await exited

      expect(code).toBe(143)
      const events = await readFile(log, "utf8")
      expect(events).toContain("build:signal:@fixture/interrupt")
      expect(events).not.toContain("test:start:")
      expect(stdout).toMatch(/(?:FAIL|SKIP) @fixture\/serial-a/)
    }
    finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM")
      await exited
    }
  })
})
