import { execFile } from "node:child_process"
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { expect, it } from "vitest"

import { nuxtFixture } from "./support/nuxt-nitro-build.ts"

const run = promisify(execFile)
const script = fileURLToPath(new URL("./fixtures/nuxt-nitro-wasi-build.ts", import.meta.url))

async function outputFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  return entries.filter(entry => entry.isFile() && entry.name.endsWith(".mjs")).map(entry => join(entry.parentPath, entry.name))
}

it.each(["native", "WASI"])("bundles Nitro file URL imports with the %s Rolldown binding", { timeout: 540_000 }, async (binding) => {
  const { app, root } = await nuxtFixture()
  try {
    await mkdir(join(app, "server/routes"), { recursive: true })
    await mkdir(join(app, "server/shared"), { recursive: true })
    await writeFile(join(app, "server/shared/team.ts"), `export const team = "wasi-file-url-team"\n`)
    await writeFile(join(app, "server/definition.ts"), `import { team } from "./shared/team"\n\nexport default { team }\n`)
    await writeFile(join(app, "server/routes/team.get.ts"), `
import { defineHandler } from "nitro/h3"
import definition from ${JSON.stringify(pathToFileURL(join(app, "server/definition.ts")).href)}
import { team } from ${JSON.stringify(pathToFileURL(join(app, "server/shared/team")).href)}
import source from ${JSON.stringify(`${pathToFileURL(join(app, "server/shared/team.ts")).href}?raw`)}

export default defineHandler(() => ({ definition, team, source }))
`)

    await run(process.execPath, [script, app], { cwd: app, env: { ...process.env, NAPI_RS_FORCE_WASI: binding === "WASI" ? "error" : "false" }, maxBuffer: 16 * 1024 * 1024, timeout: 500_000 })

    const code = (await Promise.all((await outputFiles(join(app, ".output/server"))).map(file => readFile(file, "utf8")))).join("\n")
    expect(code.match(/.{0,60}(?:from\s*|import\(\s*)["']file:.{0,80}/g)).toBeNull()
    expect(code).toContain("wasi-file-url-team")
    expect(code).toContain("export const team =")
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})
