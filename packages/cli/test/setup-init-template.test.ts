import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"
import { parse } from "yaml"

import { bundledTemplates, initTemplateInfo, initTemplates, repositoryTemplates, templateVersion } from "../src/setup/init-template.ts"
import { runInit } from "../src/setup/init.ts"
import { createProject } from "./setup-helpers.ts"
import { createCliContext, fakePrompts } from "./support/cli.ts"
import { readJson, readText } from "./support/temp.ts"

import type { ViteHubCliSpawn } from "@vite-hub/internal/cli"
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

async function run(args: string[], cwd: string, options: { files?: Record<string, string>, prompts?: InitPrompts, env?: NodeJS.ProcessEnv, latest?: string } = {}) {
  const giget = fakeGiget(options.files ?? complete)
  const requests: string[] = []
  const fetch: typeof globalThis.fetch = async (input) => {
    requests.push(String(input))
    return options.latest === undefined ? new Response("Not found", { status: 404 }) : Response.json({ version: options.latest })
  }
  const { context, stderr, stdout } = createCliContext(cwd, { env: options.env, fetch, spawn: giget.spawn })
  const exitCode = await runInit(args, context, async () => options.prompts)
  return { calls: giget.calls, exitCode, requests, stderr: stderr(), stdout: stdout() }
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
    expect([...bundledTemplates].sort()).toEqual(folders.map(entry => entry.name).sort())
    expect(initTemplates).toEqual([...bundledTemplates, ...repositoryTemplates])
    for (const { framework, name } of folders) {
      const templateName = name as typeof bundledTemplates[number]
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
    const manifest = await readJson<{ name: string, scripts: object }>(parent, "my-agent/package.json")
    expect(manifest).toEqual({
      dependencies: { "@vite-hub/agent": templateVersion(), nuxt: "^4.7.0", "vite-hub": templateVersion() },
      devDependencies: { "@vite-hub/kit": templateVersion() },
      name: "my-agent",
      optionalDependencies: { "@vite-hub/browser": templateVersion() },
      private: true,
      scripts: { dev: "nuxt dev" },
    })
    expect(await readText(parent, "my-agent/app/app.vue")).toBe(complete["app/app.vue"])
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

  it.each(repositoryTemplates)("downloads %s from its own repository and keeps the versions and pnpm settings that it pins", async (template) => {
    const parent = await createProject()
    const files = {
      "README.md": "# App\n",
      "package.json": JSON.stringify({ dependencies: { "@vite-hub/kv": "^0.3.1", "vite-hub": "^0.3.1" }, private: true }),
      "pnpm-workspace.yaml": "allowBuilds:\n  esbuild: true\n",
    }
    const result = await run(["app", "--template", template, "--yes"], parent, { files })
    expect(result.exitCode, result.stderr).toBe(0)
    const [download, install] = result.calls
    expect(download!.args.slice(0, 3)).toEqual(["dlx", "giget@3.3.1", `gh:vite-hub/${template}`])
    expect(install).toEqual({ args: ["install"], command: "pnpm", cwd: join(parent, "app") })
    expect(await readJson(parent, "app/package.json")).toEqual({ dependencies: { "@vite-hub/kv": "^0.3.1", "vite-hub": "^0.3.1" }, name: "app", private: true })
    expect(await readText(parent, "app/pnpm-workspace.yaml")).toBe(files["pnpm-workspace.yaml"])
    expect(result.stdout).toContain(`from the ${initTemplateInfo[template].title} template of vite-hub/${template}`)
    expect(result.stdout).toContain("- cd app\n- Read README.md for the rest of the setup.\n- Start the dev server: pnpm dev")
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
    const manifest = await readJson(parent, "my-vite-app/package.json")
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
    const workspace = await readText(parent, "app/pnpm-workspace.yaml")
    expect(parse(workspace)).toEqual({ allowBuilds: Object.fromEntries(builds.map(name => [name, false])) })
    const manifest = await readJson<{ dependencies: Record<string, string> }>(parent, "app/package.json")
    expect(manifest.dependencies["vite-hub"]).toBe(templateVersion())
  })

  it("declines the builds in the parent pnpm workspace that includes the app", async () => {
    const parent = await createProject({ "pnpm-workspace.yaml": "packages: [apps/*]\n" })
    const result = await run(["apps/site", "--template", "cms", "--yes", "--no-install"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(existsSync(join(parent, "apps/site/pnpm-workspace.yaml"))).toBe(false)
    expect(parse(await readText(parent, "pnpm-workspace.yaml"))).toEqual({ allowBuilds: { esbuild: false }, packages: ["apps/*"] })
  })

  it("preserves the template's own pnpm workspace settings", async () => {
    const parent = await createProject()
    const workspace = "allowBuilds:\n  esbuild: true\n"
    const result = await run(["app", "--template", "agent", "--yes", "--no-install"], parent, { files: { ...complete, "pnpm-workspace.yaml": workspace } })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(await readText(parent, "app/pnpm-workspace.yaml")).toBe(workspace)
  })

  it("fails and writes nothing when the release has only the skeleton of the template", async () => {
    const parent = await createProject()
    const result = await run(["app", "--template", "jobs", "--yes", "--no-install"], parent, { files: { "package.json": "{}\n" } })
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("SETUP_INIT_TEMPLATE_MISSING")
    expect(result.stderr).toContain(`The jobs template is not in ViteHub v${templateVersion()}`)
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it("fails and writes nothing when a template repository has no README.md", async () => {
    const parent = await createProject()
    const result = await run(["app", "--template", "calories", "--yes", "--no-install"], parent, { files: { "package.json": "{}\n" } })
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("SETUP_INIT_TEMPLATE_MISSING")
    expect(result.stderr).toContain("The calories template downloaded from gh:vite-hub/calories has no package.json or README.md.")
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

  it("names the newer release when it refuses a template that this release does not have", async () => {
    const parent = await createProject()
    const args = ["app", "--template", "next-release-template", "--dry-run", "--json"]
    const newer = `${Number(templateVersion().split(".")[0]) + 1}.0.0`
    const result = await run(args, parent, { env: { npm_config_registry: "https://registry.example" }, latest: newer })
    expect(result.exitCode).toBe(1)
    expect(result.requests).toEqual(["https://registry.example/@vite-hub%2fcli/latest"])
    expect(JSON.parse(result.stdout)).toMatchObject({ error: {
      code: "CLI_R0003",
      fix: expect.stringContaining(`This is ViteHub v${templateVersion()}, and v${newer} is on npm.`),
      message: expect.stringContaining('not "next-release-template".'),
    } })
    expect(JSON.parse(result.stdout).error.fix).toContain(`\`pnpm create vitehub@${newer}\``)

    for (const latest of [templateVersion(), undefined]) {
      const same = await run(args, parent, { latest })
      expect(JSON.parse(same.stdout).error.fix, String(latest)).toBe("Run the command with --help to see its input.")
    }
    expect((await run(["app", "--template", "agent", "--dry-run", "--json"], parent, { latest: newer })).requests).toEqual([])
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
    expect(fake.offered["Start from"]).toEqual(["vite", "nuxt", ...initTemplates])
    expect(await readJson(parent, "nightly/package.json")).toMatchObject({ name: "nightly" })
  })

  it("offers no template when a flag already chose the host", async () => {
    const parent = await createProject()
    const fake = fakePrompts({ select: ["vite"] })
    await run(["app", "--host", "node", "--no-install"], parent, { prompts: fake.prompts })
    expect(fake.offered["Start from"]).toEqual(["vite", "nuxt"])
  })
})
