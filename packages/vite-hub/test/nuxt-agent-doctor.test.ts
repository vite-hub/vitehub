import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { expect, it } from "vitest"

import { linkFixtureModules } from "./content-preview-fixture.ts"

it("keeps the Doctor manifest current after one nuxt prepare with an Agent", { timeout: 180_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vitehub-nuxt-agent-doctor-")))
  try {
    await linkFixtureModules(root, { nuxt: dirname(createRequire(import.meta.url).resolve("nuxt/package.json")) })
    const files = {
      "package.json": JSON.stringify({ private: true, type: "module" }),
      "nuxt.config.ts": `
        import viteHubNuxt from "vite-hub/nuxt"
        export default defineNuxtConfig({
          compatibilityDate: "2026-10-01",
          devtools: { enabled: false },
          modules: [[viteHubNuxt, { host: "node", agent: true, console: false }], "vite-doctor/nuxt"],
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
    const nuxt = (command: string) => promisify(execFile)(process.execPath, [join(root, "node_modules/nuxt/bin/nuxt.mjs"), command], {
      cwd: root,
      env: { ...process.env, CI: "1", VITEST: "" },
    })

    const staleHandlers = async () => {
      const manifest = JSON.parse(await readFile(join(root, ".nuxt/doctor.manifest.json"), "utf8")) as { serverHandlerMtimes: Record<string, number> }
      const stale: string[] = []
      for (const [file, mtime] of Object.entries(manifest.serverHandlerMtimes)) {
        if (!file.includes("/vitehub/agent/")) continue
        if ((await stat(file)).mtimeMs !== mtime) stale.push(file.slice(root.length + 1))
      }
      return { recorded: Object.keys(manifest.serverHandlerMtimes).filter(file => file.includes("/vitehub/agent/")).length, stale }
    }

    await nuxt("prepare")
    const first = await staleHandlers()
    expect(first.recorded).toBeGreaterThan(0)
    expect(first.stale).toEqual([])

    await nuxt("prepare")
    const second = await staleHandlers()
    expect(second.recorded).toBe(first.recorded)
    expect(second.stale).toEqual([])
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})
