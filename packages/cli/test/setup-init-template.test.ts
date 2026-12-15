import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"
import { parse } from "yaml"

import { initTemplateInfo, initTemplates, templateVersion } from "../src/setup/init-template.ts"
import { runInit } from "../src/setup/init.ts"
import { createProject } from "./setup-helpers.ts"

import type { ViteHubCliContext, ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { InitPrompts } from "../src/setup/init-wizard.ts"

const templatesRootDir = new URL("../../../templates/", import.meta.url)

const complete = {
  "README.md": "# Agent\n",
  "app/app.vue": "<template><NuxtPage /></template>\n",
  "package.json": JSON.stringify({
    dependencies: { "@vite-hub/agent": "*", nuxt: "^4.7.0", "vite-hub": "*" },
    devDependencies: { "@vite-hub/kit": "*" },
    name: "vitehub-template-agent",
    optionalDependencies: { "@vite-hub/browser": "*" },
    private: true,
    scripts: { dev: "nuxt dev" },
  }),
}

function fakeGiget(files: Record<string, string>) {
  const calls: { command: string, args: string[], cwd?: string }[] = []
  const spawn: ViteHubCliSpawn = async (command, args, options) => {
    calls.push({ args, command, ...(options?.cwd ? { cwd: options.cwd } : {}) })
    const at = args.indexOf("giget@3.3.1")
    if (at !== -1) {
      for (const [file, content] of Object.entries(files)) {
        await mkdir(join(args[at + 2]!, file, ".."), { recursive: true })
        await writeFile(join(args[at + 2]!, file), content)
      }
    }
    return { exitCode: 0, signal: null }
  }
  return { calls, spawn }
}

async function run(args: string[], cwd: string, options: { files?: Record<string, string>, prompts?: InitPrompts, env?: NodeJS.ProcessEnv } = {}) {
  const giget = fakeGiget(options.files ?? complete)
  let stdout = ""
  let stderr = ""
  const context: ViteHubCliContext = {
    cwd,
    env: options.env ?? {},
    rootDir: cwd,
    spawn: giget.spawn,
    stderr: { write: (chunk: string | Uint8Array) => { stderr += String(chunk) } },
    stdout: { write: (chunk: string | Uint8Array) => { stdout += String(chunk) } },
  }
  const exitCode = await runInit(args, context, async () => options.prompts)
  return { calls: giget.calls, exitCode, stderr, stdout }
}

function fakePrompts(answers: { text?: string[], select?: string[], confirm?: boolean[] }) {
  const asked: string[] = []
  const offered: Record<string, string[]> = {}
  const next = <T>(queue: T[] | undefined, message: string): T => {
    asked.push(message)
    if (!queue?.length) throw new Error(`no answer for "${message}"`)
    return queue.shift()!
  }
  const prompts: InitPrompts = {
    confirm: async ({ message }) => next(answers.confirm, message),
    error: () => {},
    multiselect: async ({ message }) => next(undefined, message),
    select: async ({ message, options }) => {
      offered[message] = options.map(option => option.value)
      return next(answers.select, message) as never
    },
    text: async ({ message }) => next(answers.text, message),
  }
  return { asked, offered, prompts }
}

describe("vitehub init --template", () => {
  it("lists the complete templates in templates/vite and templates/nuxt with the title and description of their template.json", async () => {
    const folders: { framework: "vite" | "nuxt", name: string }[] = []
    for (const framework of ["vite", "nuxt"] as const) {
      const dir = new URL(`${framework}/`, templatesRootDir)
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) folders.push({ framework, name: entry.name })
      }
    }
    expect([...initTemplates].sort()).toEqual(folders.map(entry => entry.name).sort())
    for (const { framework, name } of folders) {
      const templateName = name as typeof initTemplates[number]
      expect(existsSync(new URL(`${framework}/${name}/README.md`, templatesRootDir)), `templates/${framework}/${name} has no README.md, so a release from this commit would offer an incomplete template`).toBe(true)
      const { adminPath, description, title } = JSON.parse(await readFile(new URL(`${framework}/${name}/template.json`, templatesRootDir), "utf8")) as { title: string, description: string, adminPath?: string }
      expect(initTemplateInfo[templateName]).toEqual({ adminPath, description, framework, title })
    }
  })

  it("downloads the template of this CLI's release, names the package after the folder, and installs", async () => {
    const parent = await createProject()
    const result = await run(["my-agent", "--template", "agent", "--yes"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    const [download, install] = result.calls
    expect(download!.command).toBe("pnpm")
    expect(download!.args.slice(0, 3)).toEqual(["dlx", "giget@3.3.1", `gh:vite-hub/vitehub/templates/nuxt/agent#v${templateVersion()}`])
    expect(existsSync(download!.cwd!)).toBe(false)
    expect(install).toEqual({ args: ["install"], command: "pnpm", cwd: join(parent, "my-agent") })
    const manifest = JSON.parse(await readFile(join(parent, "my-agent", "package.json"), "utf8")) as { name: string, scripts: object }
    expect(manifest).toEqual({
      dependencies: { "@vite-hub/agent": templateVersion(), nuxt: "^4.7.0", "vite-hub": templateVersion() },
      devDependencies: { "@vite-hub/kit": templateVersion() },
      name: "my-agent",
      optionalDependencies: { "@vite-hub/browser": templateVersion() },
      private: true,
      scripts: { dev: "nuxt dev" },
    })
    expect(await readFile(join(parent, "my-agent", "app", "app.vue"), "utf8")).toBe(complete["app/app.vue"])
    expect(result.stdout).toContain("from the Agent template")
    expect(result.stdout).toContain("- cd my-agent\n- Read README.md for the rest of the setup")
  })

  it("starts the CMS from the matching release and points the editor to the local Console", async () => {
    const parent = await createProject()
    const result = await run(["journal", "--template", "cms", "--yes", "--json"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      framework: "nuxt",
      nextSteps: ["cd journal", "Start the dev server: pnpm dev", "Open /admin on the dev server to edit the site."],
      source: `gh:vite-hub/vitehub/templates/nuxt/cms#v${templateVersion()}`,
      status: "applied",
      template: "cms",
    })
  })

  it("downloads the Vite starter template of this CLI's release with framework vite", async () => {
    const parent = await createProject()
    const viteFiles = {
      "README.md": "# Starter\n",
      "index.html": "<title>Starter</title>\n",
      "package.json": JSON.stringify({
        dependencies: { "@vite-hub/kv": "*", nitro: "^3.0.261103-rc", "vite-hub": "*" },
        name: "vitehub-template-starter",
        private: true,
        scripts: { dev: "vite --port 3000 --strictPort" },
      }),
    }
    const result = await run(["my-vite-app", "--template", "starter", "--yes", "--json"], parent, { files: viteFiles })
    expect(result.exitCode, result.stderr).toBe(0)
    const [download] = result.calls
    expect(download!.args.slice(0, 3)).toEqual(["dlx", "giget@3.3.1", `gh:vite-hub/vitehub/templates/vite/starter#v${templateVersion()}`])
    expect(JSON.parse(result.stdout)).toMatchObject({
      framework: "vite",
      mode: "create",
      status: "applied",
      template: "starter",
    })
    const manifest = JSON.parse(await readFile(join(parent, "my-vite-app", "package.json"), "utf8"))
    expect(manifest).toMatchObject({
      dependencies: { "@vite-hub/kv": templateVersion(), nitro: "^3.0.261103-rc", "vite-hub": templateVersion() },
      name: "my-vite-app",
    })
  })

  it.each([
    ["starter", ["esbuild"]],
    ["cms", ["esbuild"]],
    ["dashboard", ["esbuild"]],
    ["agent", ["esbuild", "@mongodb-js/zstd", "node-liblzma"]],
    ["jobs", ["esbuild", "@swc/core", "cbor-extract"]],
  ] as const)("prepares %s for a deferred pnpm install", async (template, builds) => {
    const parent = await createProject()
    const result = await run(["app", "--template", template, "--yes", "--no-install"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.calls).toHaveLength(1)
    const workspace = await readFile(join(parent, "app", "pnpm-workspace.yaml"), "utf8")
    expect(parse(workspace)).toEqual({ allowBuilds: Object.fromEntries(builds.map(name => [name, false])) })
    const manifest = JSON.parse(await readFile(join(parent, "app", "package.json"), "utf8"))
    expect(manifest.dependencies["vite-hub"]).toBe(templateVersion())
  })

  it("preserves the template's own pnpm workspace settings", async () => {
    const parent = await createProject()
    const workspace = "allowBuilds:\n  esbuild: true\n"
    const result = await run(["app", "--template", "agent", "--yes", "--no-install"], parent, { files: { ...complete, "pnpm-workspace.yaml": workspace } })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(await readFile(join(parent, "app", "pnpm-workspace.yaml"), "utf8")).toBe(workspace)
  })

  it("fails and writes nothing when the release has only the skeleton of the template", async () => {
    const parent = await createProject()
    const result = await run(["app", "--template", "jobs", "--yes", "--no-install"], parent, { files: { "package.json": "{}\n" } })
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("SETUP_INIT_TEMPLATE_MISSING")
    expect(result.stderr).toContain(`The jobs template is not in ViteHub v${templateVersion()}`)
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it("plans with --dry-run and --json, and writes nothing", async () => {
    const parent = await createProject()
    const result = await run(["app", "--template", "dashboard", "--pm", "npm", "--dry-run", "--json"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.calls).toEqual([])
    expect(JSON.parse(result.stdout)).toMatchObject({
      download: { command: `npx --yes giget@3.3.1 'gh:vite-hub/vitehub/templates/nuxt/dashboard#v${templateVersion()}' app` },
      install: { command: "npm install" },
      mode: "create",
      status: "planned",
      template: "dashboard",
    })
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it("needs a new or empty folder", async () => {
    const parent = await createProject({ "app/package.json": "{}" })
    const result = await run(["app", "--template", "agent", "--yes"], parent)
    expect(result.exitCode).toBe(3)
    expect(result.stderr).toContain("SETUP_INIT_TEMPLATE_DIR")
    expect(result.calls).toEqual([])
  })

  it("refuses the flags that the template sets", async () => {
    const parent = await createProject()
    const result = await run(["app", "--template", "agent", "--host", "node", "--yes"], parent)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("--template cannot be used with --framework, --host, --features, --option, or --nuxt-nightly.")
  })

  it("asks only for the folder without a terminal, and gives a rerun with the template", async () => {
    const parent = await createProject()
    const result = await run(["--template", "agent", "--json"], parent)
    expect(result.exitCode).toBe(2)
    const output = JSON.parse(result.stdout) as { missing: { field: string }[], rerun: string }
    expect(output.missing).toEqual([{ field: "dir" }])
    expect(output.rerun).toBe("pnpm dlx vite-hub init '<dir>' --template agent --yes --json")
  })
})

describe("vitehub init wizard with templates", () => {
  it("offers the templates under Start from, and a template skips the host and the features", async () => {
    const parent = await createProject()
    const fake = fakePrompts({ confirm: [true], select: ["jobs"], text: ["nightly"] })
    const result = await run(["--no-install"], parent, { prompts: fake.prompts })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(fake.asked).toEqual(["Folder of the app", "Start from", "Create the app?"])
    expect(fake.offered["Start from"]).toEqual(["vite", "nuxt", "starter", "cms", "dashboard", "agent", "jobs"])
    expect(JSON.parse(await readFile(join(parent, "nightly", "package.json"), "utf8"))).toMatchObject({ name: "nightly" })
  })

  it("offers no template when a flag already chose the host", async () => {
    const parent = await createProject()
    const fake = fakePrompts({ select: ["vite"] })
    await run(["app", "--host", "node", "--no-install"], parent, { prompts: fake.prompts })
    expect(fake.offered["Start from"]).toEqual(["vite", "nuxt"])
  })
})
