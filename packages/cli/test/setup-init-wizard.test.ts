import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { pickableFeatures } from "../src/setup/init-wizard.ts"
import { runInit } from "../src/setup/init.ts"
import { createProject, runSetup, viteConfig } from "./setup-helpers.ts"
import { createCliContext, fakePrompts } from "./support/cli.ts"
import { readText, snapshot } from "./support/temp.ts"

import type { FakePromptAnswers } from "./support/cli.ts"

async function runWizard(args: string[], cwd: string, answers: FakePromptAnswers) {
  const fake = fakePrompts(answers, { confirmHint: true })
  const { context, stderr, stdout } = createCliContext(cwd, {
    spawn: async (command) => { throw new Error(`the wizard test must not spawn ${command}`) },
  })
  const exitCode = await runInit(["--no-install", ...args], context, async () => fake.prompts)
  return { ...fake, exitCode, stderr: stderr(), stdout: stdout() }
}

describe("vitehub init wizard", () => {
  it("asks folder, framework, host, features, and confirms, then the printed Stack command writes the same app", async () => {
    const parent = await createProject()
    const wizard = await runWizard([], parent, { confirm: [true], multiselect: [["kv", "queue"]], select: ["vite", "cloudflare"], text: ["my-app"] })
    expect(wizard.exitCode, wizard.stderr).toBe(0)
    expect(wizard.asked).toEqual(["Folder of the app", "Start from", "Host", "Features (space to select, enter for none)", "Create the app? (Y/n)"])

    const stack = /^Stack: (.+)$/mu.exec(wizard.stdout)?.[1]
    expect(stack).toMatch(/^pnpm dlx vite-hub init my-app --host cloudflare --features kv,queue --framework vite /u)

    const again = await createProject()
    const replay = await runSetup(["init", ...stack!.replace("pnpm dlx vite-hub init ", "").split(" "), "--no-install"], again)
    expect(replay.exitCode, replay.stderr).toBe(0)
    expect(await snapshot(join(again, "my-app"))).toEqual(await snapshot(join(parent, "my-app")))
  })

  it("keeps the package manager from --pm in the Stack command of an app without a lockfile", async () => {
    const wizard = await runWizard(["app", "--framework", "vite", "--host", "node", "--features", "kv", "--pm", "bun", "--yes"], await createProject(), {})
    expect(wizard.exitCode, wizard.stderr).toBe(0)
    expect(wizard.stdout).toContain("Stack: pnpm dlx vite-hub init app --host node --features kv --framework vite --pm bun --yes\n")
  })

  it("asks only for what the flags did not give", async () => {
    const parent = await createProject()
    const wizard = await runWizard(["app", "--host", "node"], parent, { confirm: [true], multiselect: [[]], select: ["vite"] })
    expect(wizard.exitCode, wizard.stderr).toBe(0)
    expect(wizard.asked).toEqual(["Start from", "Features (space to select, enter for none)", "Create the app? (Y/n)"])
  })

  it("asks a provider option that has choices, then plans again", async () => {
    const parent = await createProject()
    const wizard = await runWizard(["app", "--framework", "vite", "--host", "vercel", "--features", "email", "--yes"], parent, { select: ["resend"] })
    expect(wizard.exitCode, wizard.stderr).toBe(0)
    expect(wizard.asked).toEqual(["Choose email.driver"])
    expect(await readText(parent, "app/vite.config.ts")).toContain("email: { driver: \"resend\" }")
  })

  it("asks for both a provider choice and locale input", async () => {
    const parent = await createProject()
    const wizard = await runWizard(["app", "--framework", "vite", "--host", "vercel", "--features", "email,i18n", "--yes"], parent, { select: ["resend"], text: ['["en","es"]'] })
    expect(wizard.exitCode, wizard.stderr).toBe(0)
    expect(wizard.asked).toEqual(["Choose email.driver", 'Enter i18n.locales as a JSON array, such as ["en","es"]'])
    const config = await readText(parent, "app/vite.config.ts")
    expect(config).toContain('driver: "resend"')
    expect(config).toContain('locales: ["en", "es"]')
  })

  it("can add Auth when choosing signed MCP access", async () => {
    const parent = await createProject()
    const wizard = await runWizard(["app", "--framework", "vite", "--host", "node", "--features", "mcp", "--yes"], parent, { select: ["true"], confirm: [true] })
    expect(wizard.exitCode, wizard.stderr).toBe(0)
    expect(wizard.asked).toEqual(["Choose mcp.auth", "Enable Auth for signed MCP requests? (Y/n)"])
    expect(wizard.stdout).toContain("--features auth,mcp")
  })

  it("lets the user revise the selection instead of enabling Auth or making MCP public", async () => {
    const parent = await createProject()
    const wizard = await runWizard(["app", "--framework", "vite", "--host", "node", "--yes"], parent, { confirm: [false], multiselect: [["mcp"], ["kv"]], select: ["true"] })
    expect(wizard.exitCode, wizard.stderr).toBe(0)
    expect(wizard.errors).toHaveLength(1)
    expect(wizard.stdout).toContain("--features kv")
    expect(wizard.stdout).not.toContain("mcp")
  })

  it("asks the folder again when it holds files that are not an app", async () => {
    const parent = await createProject({ "notes/todo.txt": "x" })
    const wizard = await runWizard(["--framework", "vite", "--host", "node", "--features", "", "--yes"], parent, { text: ["notes/todo.txt", "notes/todo.txt/app", "notes", "app"] })
    expect(wizard.exitCode, wizard.stderr).toBe(0)
    expect(wizard.asked).toEqual(Array.from({ length: 4 }, () => "Folder of the app"))
    expect(wizard.errors).toHaveLength(3)
  })

  it("keeps the host for an existing stack and prints its diff on stderr before confirmation", async () => {
    const parent = await createProject({
      "app/package.json": JSON.stringify({ dependencies: { "vite-hub": "1.0.0" }, devDependencies: { vite: "8.0.0" }, name: "app", type: "module" }),
      "app/vite.config.ts": viteConfig('{ host: "node", kv: true }'),
    })
    const wizard = await runWizard(["app", "--features", "blob"], parent, { confirm: [false] })
    expect(wizard.exitCode).toBe(1)
    expect(wizard.asked).toEqual(["Apply these changes? (y/N)"])
    expect(wizard.stderr).toContain("Stack:")
    expect(wizard.stderr).toContain("--host node")
    expect(wizard.stdout).toBe("")
  })

  it("skips the framework question for an existing app and confirms its diff with no as the default", async () => {
    const parent = await createProject({
      "app/package.json": JSON.stringify({ dependencies: { "vite-hub": "1.0.0" }, devDependencies: { vite: "8.0.0" }, name: "app", type: "module" }),
      "app/vite.config.ts": viteConfig(""),
    })
    const wizard = await runWizard(["app"], parent, { confirm: [false], multiselect: [["kv"]], select: ["node"] })
    expect(wizard.exitCode).toBe(1)
    expect(wizard.asked).toEqual(["Host", "Features (space to select, enter for none)", "Apply these changes? (y/N)"])
    expect(wizard.stderr).toContain("Nothing was written.")
  })

  it("never asks with --json", async () => {
    const parent = await createProject()
    const wizard = await runWizard(["--json"], parent, {})
    expect(wizard.exitCode).toBe(2)
    expect(wizard.asked).toEqual([])
    expect(JSON.parse(wizard.stdout).missing.map((item: { field: string }) => item.field)).toEqual(["dir", "host", "features"])
  })

  it("offers only the features that the host supports and that are not always on", () => {
    const ids = pickableFeatures("netlify").map(option => option.value)
    expect(ids).not.toContain("env")
    expect(pickableFeatures("netlify").every(option => !option.hint?.includes("`"))).toBe(true)
  })
})

describe("vitehub init without a terminal", () => {
  it("tells npm create users to put -- before the flags", async () => {
    const parent = await createProject()
    const result = await runSetup(["init", "app"], parent, { npm_command: "init" })
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain("npm create vitehub@latest -- my-app")
  })
})
