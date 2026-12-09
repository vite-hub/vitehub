import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { expect, it } from "vitest"

import { linkFixtureModules } from "./content-preview-fixture.ts"

it("bundles current Agent Definitions when Nuxt reuses its Vue build", { timeout: 120_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vitehub-nuxt-agent-cache-")))
  try {
    await linkFixtureModules(root, { nuxt: dirname(createRequire(import.meta.url).resolve("nuxt/package.json")) })
    const files = {
      "package.json": JSON.stringify({ private: true, type: "module" }),
      "nuxt.config.ts": `
        import { appendFile, writeFile } from "node:fs/promises"
        import viteHubNuxt from "vite-hub/nuxt"
        export default defineNuxtConfig({
          compatibilityDate: "2026-10-01",
          devtools: { enabled: false },
          experimental: { buildCache: true, nitroViteEnvironment: false },
          hooks: { "build:before": () => appendFile(".vue-builds", "built\\n") },
          modules: [
            [viteHubNuxt, { host: "node", agent: true, console: false }],
            (_options, nuxt) => {
              nuxt.hook("nitro:build:before", nitro => writeFile(".build-paths.json", JSON.stringify({
                buildDir: nuxt.options.buildDir,
                serverDir: nitro.options.output.serverDir,
              })))
            },
          ],
          telemetry: false,
        })
      `,
      "app/app.vue": "<template><p>Hello</p></template>\n",
      "server/agents/support.ts": "export default {}\n",
    }
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), source)
    }
    const build = () => promisify(execFile)(process.execPath, [join(root, "node_modules/nuxt/bin/nuxt.mjs"), "build"], {
      cwd: root,
      env: { ...process.env, CI: "1", NODE_ENV: "production", VITEST: "" },
    }).catch((error: Error & { stdout?: string }) => {
      throw new Error(`${error.message}\n${error.stdout ?? ""}`, { cause: error })
    })

    await build()
    const builds = join(root, ".vue-builds")
    await expect(readFile(builds, "utf8")).resolves.toBe("built\n")
    await rename(join(root, "server/agents/support.ts"), join(root, "server/agents/help.ts"))
    await build()
    await expect(readFile(builds, "utf8")).resolves.toBe("built\n")
    const { buildDir, serverDir } = JSON.parse(await readFile(join(root, ".build-paths.json"), "utf8")) as { buildDir: string, serverDir: string }
    const registry = await readFile(join(buildDir, "vitehub/agent/registry-agents.mjs"), "utf8")
    expect(registry).toContain("help.ts")
    expect(registry).not.toContain("support.ts")
    const chunks = (await readdir(serverDir, { recursive: true })).filter(file => file.endsWith(".mjs"))
    const bundle = (await Promise.all(chunks.map(file => readFile(join(serverDir, file), "utf8")))).join("\n")
    expect(bundle).toMatch(/markDiscoveredAgentName\(agents(?:\["help"\]|\.help), "help"\)/)
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})
