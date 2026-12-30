/** Serve the packaged Console in development. Relative links preserve the app base when the host strips it. */
import "#vitehub/console/app"
import { readFile, stat } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, extname, join } from "node:path"

import { consoleRequest, withConsoleAccess } from "./access.ts"
import { consoleDevelopmentContext } from "./development.ts"
import { assertConsoleRequest, consoleRequestError, consoleRoute, type ConsoleRoute } from "./request.ts"
import { sitePageHeaders } from "./site-pages.ts"

const assetTypes = new Map([
  [".css", "text/css"],
  [".js", "text/javascript"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
])

export function localConsolePage(path: string): ConsoleRoute | undefined {
  const { projectRoot } = consoleDevelopmentContext()
  if (!projectRoot) return
  return consoleRoute(withConsoleAccess(async (event) => {
    assertConsoleRequest(event, ["GET", "HEAD"])
    const manifest = createRequire(join(projectRoot, "package.json")).resolve("vite-hub/package.json")
    const root = join(dirname(manifest), "dist/console-local")
    const head = consoleRequest(event).method === "HEAD"
    const extension = extname(path)
    if (path.startsWith("/assets/") && extension) {
      const type = assetTypes.get(extension)
      const file = join(root, path)
      if (!type || !/^\/assets\/(?:[\w-]+\/)*[\w.-]+$/.test(path) || !(await stat(file, { throwIfNoEntry: false }))?.isFile()) {
        throw consoleRequestError(404, "Console asset not found.")
      }
      return new Response(head ? null : await readFile(file), { headers: { ...sitePageHeaders, "content-type": type } })
    }
    const html = await readFile(join(root, "index.html"), "utf8")
    const base = path ? "../".repeat(path.split("/").length - 2) || "./" : "./console/"
    return new Response(head ? null : html.replaceAll("/_vitehub/console/assets/", base + "assets/"), {
      headers: sitePageHeaders,
    })
  }, { anySection: true, runtime: "none" }))
}
