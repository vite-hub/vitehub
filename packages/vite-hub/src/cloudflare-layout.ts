import { isPathInside } from "@vite-hub/internal/paths"
import { join, relative, resolve } from "node:path"

interface CloudflareLayoutNitro {
  hooks: {
    beforeEach: (callback: (event: { name: string }) => void) => void
    hookOnce: (name: "build:before", callback: () => void) => () => void
  }
  options: {
    baseURL?: string
    cloudflare?: { deployConfig?: boolean }
    commands: Record<string, unknown>
    output: { dir: string, publicDir: string, serverDir: string }
    rootDir: string
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function outputRelativeArgument(outputDir: string, file: string): string {
  const path = relative(outputDir, file).replaceAll("\\", "/")
  return /^[\w./-]+$/.test(path) ? `./${path}` : `./${shellQuote(path)}`
}

/**
 * Nitro may put the Worker folder inside the public folder when the Nitro config sets `serverDir` under `public`.
 * Before each build, moves the output next to the public folder and points the generated Wrangler deploy command at the
 * folder that exists.
 */
export function installCloudflareLayout(
  nitro: CloudflareLayoutNitro,
  options: { directory: string, ownsDeploy: () => boolean, sandboxTask: boolean },
): void {
  const deployCommand = () => {
    const { dir, serverDir } = nitro.options.output
    const config = outputRelativeArgument(dir, join(serverDir, "wrangler.json"))
    return `npx wrangler deploy --config ${config}${options.sandboxTask ? " --containers-rollout=gradual" : ""}`
  }
  const generated = nitro.options.cloudflare?.deployConfig !== false && !options.ownsDeploy() ? deployCommand() : undefined
  if (generated) nitro.options.commands.deploy = generated
  let removeLayout: (() => void) | undefined
  nitro.hooks.beforeEach(({ name }) => {
    if (name !== "build:before") return
    removeLayout?.()
    removeLayout = nitro.hooks.hookOnce("build:before", () => {
      const { baseURL = "/", output, rootDir } = nitro.options
      const segments = baseURL.split("/").filter(Boolean)
      const assetsDir = resolve(output.publicDir, "../".repeat(segments.length))
      if (isPathInside(assetsDir, output.serverDir)) {
        const dir = resolve(rootDir, options.directory)
        const publicDir = join(dir, "public", ...segments)
        nitro.options.output = { ...output, dir, publicDir, serverDir: join(dir, "server") }
      }
      if (generated && nitro.options.commands.deploy === generated) {
        nitro.options.commands.deploy = deployCommand()
      }
    })
  })
}
