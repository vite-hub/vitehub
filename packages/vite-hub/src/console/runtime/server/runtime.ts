import { installOperationRegistryLoader } from "@vite-hub/internal/operation-registry"

interface ConsoleRuntimeState {
  load: () => Promise<() => void>
  pending?: Promise<void>
}

const runtimeKey: unique symbol = Symbol.for("vitehub.console.runtime")
// SAFETY: This module owns the process slot shared by separately bundled generated plugins and Console routes.
const scope = globalThis as typeof globalThis & { [runtimeKey]?: ConsoleRuntimeState }

/** The generated Console app module calls this when it loads. `load` imports the runtime and returns its synchronous installer. */
export function installConsoleRuntime(load: () => Promise<() => void>): void {
  scope[runtimeKey] = { load }
  installOperationRegistryLoader(loadConsoleRuntime)
}

/** Load the Console runtime once. Without an installed runtime, there is nothing to load. */
export async function loadConsoleRuntime(): Promise<void> {
  while (true) {
    const state = scope[runtimeKey]
    if (!state) return
    await (state.pending ??= state.load().then((install) => {
      if (scope[runtimeKey] === state) install()
    }).catch((error: unknown) => {
      state.pending = undefined
      throw error
    }))
    if (scope[runtimeKey] === state) return
  }
}
