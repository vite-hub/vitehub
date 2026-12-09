let installedKV: typeof import("@vite-hub/kv") | undefined

/**
 * Hands the KV module that Vite resolved to Channels. Node loads this package without Vite in `vite dev`,
 * so its own `@vite-hub/kv` import would miss the host's KV configuration. The `vite dev` Nitro plugin calls this.
 */
export function installChannelKV(module: typeof import("@vite-hub/kv") | undefined): void {
  installedKV = module
}

/** The Agent Vite plugin keeps `@vite-hub/kv` external when the host does not configure KV. */
export async function importOptionalKV(onError: (cause: unknown) => never = rethrow): Promise<typeof import("@vite-hub/kv")> {
  return installedKV ?? await import("@vite-hub/kv").catch(onError)
}

function rethrow(cause: unknown): never {
  throw cause
}
