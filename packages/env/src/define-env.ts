import { createRuntimeRegistry } from "./core/resolve.ts"
import { isRuntimeEnvEntry, runtimeRegistryEntries } from "./core/registry.ts"
import { invalidEnvDeclaration } from "./core/errors.ts"
import { resolveServerEnv } from "./server.ts"

import type { EnvOptions, EnvRuntimeRegistry, InferServerEnv } from "./types.ts"
import type { ViteHubContext } from "@vite-hub/runtime"

/** The options of `defineEnv()`, with a typed reader for their `server` declarations. */
export type EnvDefinition<TOptions extends EnvOptions> = TOptions & {
  /**
   * Reads the `server` declarations from the host variables now. It works in the built app on every host and in plain
   * Node, such as `node --test`, without a Vite build. A missing required value throws `ENV_REQUIRED_MISSING`.
   * If Server Env uses `env.schemaFrom()`, use the generated reader for the whole definition instead.
   */
  readonly useServerEnv: (event?: ViteHubContext) => InferServerEnv<TOptions["server"]>
}

/**
 * Declares the Env of an app once. Pass the result to `vitehub({ env })` so the build, `vitehub env push`,
 * `vitehub env example`, and Cloudflare `vars` read it, and import it in server code and tests to read typed values.
 */
export function defineEnv<const TOptions extends EnvOptions>(options: TOptions): EnvDefinition<TOptions> {
  let registry: EnvRuntimeRegistry | undefined
  const useServerEnv = (event?: ViteHubContext) => {
    if (!registry) {
      const candidate = createRuntimeRegistry(options.server, { prefix: options.prefix, schemaModules: true })
      for (const { entry, path } of runtimeRegistryEntries(candidate)) {
        if (isRuntimeEnvEntry(entry) && entry.schemaModule) {
          throw invalidEnvDeclaration(path, `${path} uses env.schemaFrom(). Use the generated useServerEnv() for this whole definition instead.`)
        }
      }
      registry = candidate
    }
    return resolveServerEnv(registry, event)
  }
  // SAFETY: the reader resolves the same declarations that InferServerEnv types. It is not enumerable, so the Env plugin does not see it.
  return Object.defineProperty(options, "useServerEnv", { value: useServerEnv }) as EnvDefinition<TOptions>
}
