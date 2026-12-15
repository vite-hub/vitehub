import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { webContainerHeaders, webContainerVitePlugin } from "@vite-hub/web-container/vite"
import { build, createNitro, prepare } from "nitro/builder"
import { resolveConfig } from "vite"
import { expect, it } from "vitest"

it.each(["/", "/mount/"])("serves the preview callback at the origin root with Nitro baseURL %s", async (baseURL) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-web-container-connect-"))
  try {
    const editorHandler = join(root, "editor.mjs")
    await writeFile(editorHandler, "export default () => 'editor'\n")
    const config = await resolveConfig({
      configFile: false,
      root,
      plugins: [webContainerVitePlugin({ routes: ["/**"] })],
    }, "build")
    const nitro = await createNitro({ ...config.nitro, baseURL, rootDir: root, preset: "standard", routes: { "/editor": editorHandler } })
    try {
      await prepare(nitro)
      await build(nitro)
    }
    finally {
      await nitro.close()
    }

    const entry = pathToFileURL(join(nitro.options.output.serverDir, "index.mjs")).href
    const { default: server } = await import(entry) as { default: { fetch: (request: Request) => Promise<Response> } }
    const request = (path: string, method = "GET") => server.fetch(new Request(`https://example.com${path}`, { method }))
    const callback = await request("/webcontainer/connect/abc12345?preview=1")
    expect(callback.status).toBe(200)
    expect(callback.headers.get("content-type")).toContain("text/html")
    for (const name of Object.keys(webContainerHeaders)) expect(callback.headers.get(name)).toBe("unsafe-none")
    expect(await callback.text()).toContain("setupConnect()")
    expect((await request("/webcontainer/connect/abc12345", "POST")).ok).toBe(false)

    const editor = await request(`${baseURL}editor`)
    expect(await editor.text()).toBe("editor")
    for (const [name, value] of Object.entries(webContainerHeaders)) expect(editor.headers.get(name)).toBe(value)
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}, 60_000)
