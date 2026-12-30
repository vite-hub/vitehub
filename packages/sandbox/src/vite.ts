import { resolve } from "node:path"

import { ownModule } from "@vite-hub/internal/build/paths"
import { resolveViteHubProjectRoot, viteHubNitroCodeDir } from "@vite-hub/internal/build/vite"
import { writeFileIfChangedSync } from "@vite-hub/internal/definition-catalog"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"

import { sandboxErrorDiagnostics } from "./error-diagnostics.ts"

import type { SandboxConfigDriver } from "./use-sandbox.ts"
import type { Plugin } from "vite"

/** The `sandbox` options of `vitehub()`. */
export interface SandboxOptions {
  /** The driver of each `useSandbox()` call that passes no `driver`. Without it, ViteHub uses the Sandbox of the host. */
  driver?: SandboxConfigDriver
}

const stateModule = ownModule(import.meta.url, "internal/state")

function secretOf(driver: SandboxConfigDriver | undefined): string | undefined {
  if (typeof driver !== "object" || driver.kind !== "vercel") return undefined
  if (Object.hasOwn(driver, "token")) return "token"
  const source: unknown = Reflect.get(driver, "source")
  if (typeof source !== "object" || source === null) return undefined
  if (Object.hasOwn(source, "password")) return "source.password"
  const url: unknown = Reflect.get(source, "url")
  return typeof url === "string" && URL.canParse(url) && (new URL(url).username || new URL(url).password) ? "source.url" : undefined
}

/** Sets the driver of `useSandbox()` for the server, from `vitehub({ sandbox: { driver } })`. */
export function hubSandbox(options: SandboxOptions = {}): Plugin {
  return {
    name: "@vite-hub/sandbox/vite",
    enforce: "pre",
    config(config) {
      const secret = secretOf(options.driver)
      if (secret) throw sandboxErrorDiagnostics.SANDBOX_CONFIG_SECRET({ option: secret })
      const file = resolve(resolveViteHubProjectRoot(config.root ?? process.cwd()), viteHubNitroCodeDir(config), "nitro/sandbox/plugin.ts")
      writeFileIfChangedSync(file, [
        "import { definePlugin } from 'nitro'",
        `import { setSandboxDriver } from ${JSON.stringify(stateModule)}`,
        "",
        "export default definePlugin(() => {",
        `  setSandboxDriver(${JSON.stringify(options.driver)})`,
        "})",
        "",
      ].join("\n"))
      const kit = createNitroServerKit(Reflect.get(config, "nitro"))
      kit.addPlugin(file, "start")
      Reflect.set(config, "nitro", kit.config)
    },
  }
}
