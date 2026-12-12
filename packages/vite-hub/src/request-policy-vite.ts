import { env } from "@vite-hub/env/vite"
import { ownModule } from "@vite-hub/internal/build/paths"
import { createNoExternalAddition, isServerEnvironment, VITEHUB_ENV_SERVER } from "@vite-hub/internal/build/vite"
import { generatedNitroPlugin } from "./generated-nitro-plugin.ts"
import { securityHeadersNitroModule, type ResolvedSecurity } from "./security-vite.ts"

import type { CompressPolicy } from "@vite-hub/compress"
import type { ResolvedCompressPlan } from "@vite-hub/compress/vite"
import type { EnvRuntimeConfigOptions } from "@vite-hub/env"
import type { Plugin } from "vite"
import type { RequestPolicyOptions } from "./_internal/runtime/request-policy.ts"
import type { ViteHubHost } from "./deployment.ts"

const mergeCompressNoExternal = createNoExternalAddition("@vite-hub/compress")

/** Resolved compression plans and runtime installer module for `request-policy.mjs`. */
export interface ResolvedCompressRequestPolicy {
  builtPlan: ResolvedCompressPlan
  devPlan: ResolvedCompressPlan
  runtimeModule: string
}

function toCompressRuntimePolicy(plan: ResolvedCompressPlan): CompressPolicy {
  return {
    compressor: plan.compressor,
    encodings: plan.encodings,
    etag: plan.etag,
    exclude: plan.exclude,
    threshold: plan.threshold,
  }
}

function shouldInstallCompress(plan: ResolvedCompressPlan): boolean {
  return plan.etag || plan.encodings.length > 0
}

/** `sameOriginWrites` options of `vitehub()`. */
export interface SameOriginWritesOptions {
  /**
   * Path prefixes that take writes from other sites, such as `/api/forms/contact` for a Form with `origins`. A prefix
   * matches the path itself and the paths below it.
   */
  exclude?: string[]
}

/**
 * Render the Nitro plugin that installs `trustProxy`, `VITEHUB_TRUST_PROXY`, the public origin, `sameOriginWrites`,
 * `compress`, and `security`. The public origin is off in `vite dev`. `compress` wraps `nitroApp.fetch` after
 * `installRequestPolicy`, and `security` wraps it last so compressed responses, 304 responses, and 403 responses from
 * `sameOriginWrites` all get the security headers.
 */
export function renderRequestPolicyNitroPlugin(
  options: RequestPolicyOptions,
  security?: ResolvedSecurity,
  compress?: ResolvedCompressRequestPolicy,
): string {
  const installCompressActive = Boolean(compress && (shouldInstallCompress(compress.builtPlan) || shouldInstallCompress(compress.devPlan)))
  return [
    `import { installRequestPolicy } from ${JSON.stringify(ownModule(import.meta.url, "_internal/runtime/request-policy"))}`,
    ...installCompressActive && compress ? [`import { installCompress } from ${JSON.stringify(compress.runtimeModule)}`] : [],
    ...security ? [`import { installSecurity } from ${JSON.stringify(ownModule(import.meta.url, "_internal/runtime/security"))}`] : [],
    "",
    ...installCompressActive && compress
      ? [
          `const builtCompressPolicy = ${JSON.stringify(toCompressRuntimePolicy(compress.builtPlan))}`,
          `const devCompressPolicy = ${JSON.stringify(toCompressRuntimePolicy(compress.devPlan))}`,
          "",
        ]
      : [],
    "export default function viteHubRequestPolicyPlugin(nitroApp) {",
    `  installRequestPolicy(nitroApp, { ...${JSON.stringify(options)}, publicOrigin: !import.meta.dev })`,
    ...installCompressActive ? [renderInstallCompress()] : [],
    ...security ? [renderInstallSecurity(security)] : [],
    "}",
    "",
  ].join("\n")
}

function renderInstallCompress(): string {
  return [
    "  if (!import.meta.prerender) {",
    "    const compressPolicy = import.meta.dev ? devCompressPolicy : builtCompressPolicy",
    "    if (compressPolicy.etag || compressPolicy.encodings.length > 0) installCompress(nitroApp, { ...compressPolicy, dev: import.meta.dev })",
    "  }",
  ].join("\n")
}

function renderInstallSecurity({ headers, devHeaders, maxBodySize }: ResolvedSecurity): string {
  if (devHeaders.length === 0 && maxBodySize === undefined) return `  if (!import.meta.dev) installSecurity(nitroApp, { headers: ${JSON.stringify(headers)} })`
  return `  installSecurity(nitroApp, { headers: import.meta.dev ? ${JSON.stringify(devHeaders)} : ${JSON.stringify(headers)}${maxBodySize === undefined ? "" : `, maxBodySize: ${maxBodySize}`} })`
}

/**
 * Install the policy synchronously before other Nitro plugins can defer initialization. Server entries capture
 * `nitroApp.fetch` immediately, so installing after an async plugin would leave that captured entry unprotected.
 */
export function requestPolicyVitePlugin(
  host: ViteHubHost,
  options: { trustProxy?: boolean, sameOriginWrites?: boolean | SameOriginWritesOptions },
  security: ResolvedSecurity | undefined,
  compress?: ResolvedCompressRequestPolicy,
): Plugin {
  const sameOriginWrites = options.sameOriginWrites
  const policy: RequestPolicyOptions = {
    trustProxy: options.trustProxy === true,
    trustProxyAddress: host === "node",
    sameOriginWrites: sameOriginWrites ? { exclude: sameOriginWrites === true ? [] : sameOriginWrites.exclude ?? [] } : false,
  }
  const headers = security?.headers ?? []
  const plugin = generatedNitroPlugin("vite-hub/request-policy", "request-policy.mjs", () => renderRequestPolicyNitroPlugin(policy, security, compress), {
    position: "start",
    configure: (nitro, { command }) => {
      if (command === "build" && headers.length > 0) nitro.modules = [...Array.isArray(nitro.modules) ? nitro.modules : [], securityHeadersNitroModule(headers)]
      if (command === "build" && compress?.builtPlan.staticPrecompress && nitro.compressPublicAssets === undefined) {
        nitro.compressPublicAssets = compress.builtPlan.staticPrecompress
      }
    },
  })
  if (!compress) return plugin
  return {
    ...plugin,
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return { resolve: { noExternal: mergeCompressNoExternal(config.resolve?.noExternal) } }
    },
  }
}

/**
 * Declare `VITEHUB_TRUST_PROXY` in Server Env, so the Console Env page and `vitehub env` show it. The request policy
 * reads the variable on each request, so `docker run -e VITEHUB_TRUST_PROXY=1` turns on proxy trust without a rebuild.
 */
export function trustProxyEnvPlugin(): Plugin {
  return {
    name: "vite-hub/trust-proxy-env",
    enforce: "pre",
    config: {
      order: "pre",
      handler(config) {
        const trustProxy = env({
          description: "Set to `1` or `true` when a proxy that you run ends TLS in front of the server, such as Caddy or nginx. The server then trusts its `X-Forwarded-Proto`, and on Node its `X-Forwarded-For`. Same as `vitehub({ trustProxy: true })`, without a rebuild.",
          optional: true,
          source: env.source("VITEHUB_TRUST_PROXY", { canonical: false }),
        })
        // SAFETY: hubEnv() reads this private key and applies the application's declarations over it.
        const contributed = (config as typeof config & { [VITEHUB_ENV_SERVER]?: EnvRuntimeConfigOptions })[VITEHUB_ENV_SERVER]
        Reflect.set(config, VITEHUB_ENV_SERVER, { ...contributed, vitehub: { trustProxy } })
      },
    },
  }
}
