import type { Result } from "@vite-hub/runtime"

interface ChannelKVModule {
  kv: {
    get(key: string): Promise<Result<unknown>>
    set(key: string, value: unknown): Promise<Result<void>>
  }
}

let installedKV: ChannelKVModule | undefined

/**
 * Hands the KV module that Vite resolved to Channels. Node loads this package without Vite in `vite dev`,
 * so its own `@vite-hub/kv` import would miss the host's KV configuration. The `vite dev` Nitro plugin calls this.
 */
export function installChannelKV(module: ChannelKVModule | undefined): void {
  installedKV = module
}

/** The Agent Vite plugin keeps `@vite-hub/kv` external when the host does not configure KV. */
export async function importOptionalKV(onError: (cause: unknown) => never = rethrow): Promise<ChannelKVModule> {
  return installedKV ?? await import("@vite-hub/kv").catch(onError)
}

function rethrow(cause: unknown): never {
  throw cause
}
