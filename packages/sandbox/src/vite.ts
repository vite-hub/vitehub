import { resolve } from "node:path"

import { ownModule } from "@vite-hub/internal/build/paths"
import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { writeFileIfChangedSync } from "@vite-hub/internal/definition-catalog"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"

import type { SandboxConfigDriver } from "./use-sandbox.ts"
import type { Plugin } from "vite"

/** The `sandbox` options of `vitehub()`. */
export interface SandboxOptions {
  /** The driver of each `useSandbox()` call that passes no `driver`. Without it, ViteHub uses the Sandbox of the host. */
  driver?: SandboxConfigDriver
}

const generatedPlugin = ".vitehub/nitro/sandbox/plugin.ts"
const stateModule = ownModule(import.meta.url, "internal/state")

/** Sets the driver of `useSandbox()` for the server, from `vitehub({ sandbox: { driver } })`. */
export function hubSandbox(options: SandboxOptions = {}): Plugin {
  return {
    name: "@vite-hub/sandbox/vite",
    enforce: "pre",
    config(config) {
      const file = resolve(resolveViteHubProjectRoot(config.root ?? process.cwd()), generatedPlugin)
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
