import { buildDiagnostics } from "./build-diagnostics.ts"
/** The host that ViteHub builds for: the `host` option of `vitehub()` and the value of `VITEHUB_HOST`. */
export type ViteHubHost = "aws-lambda" | "cloudflare" | "deno" | "netlify" | "node" | "vercel"
export type DeploymentRuntime = "deno" | "node" | "workerd"
export type DeploymentService = "blob" | "browser" | "queue" | "rateLimit" | "realtime" | "sandbox"

type SupportedDeploymentServicePolicy<TDriver extends string, TGuarantee extends string = "native"> = {
  driver: TDriver
  guarantee: TGuarantee
  supported: true
}

type UnsupportedDeploymentServicePolicy = {
  reason: string
  supported: false
}

export interface DeploymentServices {
  blob: SupportedDeploymentServicePolicy<"cloudflare" | "fs" | "netlify-blobs" | "vercel", "native" | "single-host"> | UnsupportedDeploymentServicePolicy
  browser: SupportedDeploymentServicePolicy<"cdp" | "cloudflare" | "local", "native" | "single-host"> | UnsupportedDeploymentServicePolicy
  queue: SupportedDeploymentServicePolicy<"cloudflare" | "local" | "netlify" | "vercel", "native" | "single-host"> | UnsupportedDeploymentServicePolicy
  rateLimit: SupportedDeploymentServicePolicy<"durable-object" | "kv" | "memory", "native" | "process-local"> | UnsupportedDeploymentServicePolicy
  realtime: SupportedDeploymentServicePolicy<"cloudflare" | "node", "native"> | UnsupportedDeploymentServicePolicy
  sandbox: SupportedDeploymentServicePolicy<"cloudflare" | "container" | "vercel", "native" | "single-host"> | UnsupportedDeploymentServicePolicy
}

export type DeploymentServicePolicy = DeploymentServices[DeploymentService]

export interface DeploymentOutputPlan {
  directory: string
  entry?: string
  packaging: "deno-node-modules" | "none"
}

export interface DeploymentPlan {
  host: ViteHubHost
  nitroPreset: "aws-lambda" | "cloudflare-module" | "deno-deploy" | "netlify" | "node-server" | "vercel"
  output: DeploymentOutputPlan
  runtime: DeploymentRuntime
  services: DeploymentServices
}

const unsupported = (reason: string): UnsupportedDeploymentServicePolicy => ({ reason, supported: false })

const plans = {
  "aws-lambda": {
    host: "aws-lambda",
    nitroPreset: "aws-lambda",
    output: { directory: ".output", entry: "server/index.mjs", packaging: "none" },
    runtime: "node",
    services: {
      blob: unsupported("AWS Lambda has no default bucket and its local storage is temporary."),
      browser: unsupported("AWS Lambda has no built-in Browser Provider."),
      queue: unsupported("ViteHub has no AWS Lambda Queue driver."),
      rateLimit: unsupported("AWS Lambda has no built-in distributed Rate Limit driver."),
      realtime: unsupported("AWS Lambda has no shared room authority for Realtime."),
      sandbox: unsupported("AWS Lambda has no built-in isolated Sandbox Provider."),
    },
  },
  cloudflare: {
    host: "cloudflare",
    nitroPreset: "cloudflare-module",
    output: { directory: ".output", entry: "server/index.mjs", packaging: "none" },
    runtime: "workerd",
    services: {
      blob: { driver: "cloudflare", guarantee: "native", supported: true },
      browser: { driver: "cloudflare", guarantee: "native", supported: true },
      queue: { driver: "cloudflare", guarantee: "native", supported: true },
      rateLimit: { driver: "durable-object", guarantee: "native", supported: true },
      realtime: { driver: "cloudflare", guarantee: "native", supported: true },
      sandbox: { driver: "cloudflare", guarantee: "native", supported: true },
    },
  },
  deno: {
    host: "deno",
    nitroPreset: "deno-deploy",
    output: { directory: ".output", entry: "server/index.mjs", packaging: "deno-node-modules" },
    runtime: "deno",
    services: {
      blob: unsupported(
        "Deno Deploy has no built-in durable Blob Store with ViteHub's object-storage contract.",
      ),
      browser: unsupported("Deno Deploy has no built-in Browser Provider."),
      queue: unsupported(
        "Deno Deploy has no built-in Queue Provider with ViteHub's delivery contract.",
      ),
      rateLimit: unsupported("Deno Deploy has no built-in distributed Rate Limit driver."),
      realtime: unsupported("Deno Deploy has no shared room authority for Realtime."),
      sandbox: unsupported("Deno Deploy has no built-in isolated Sandbox Provider."),
    },
  },
  netlify: {
    host: "netlify",
    nitroPreset: "netlify",
    output: { directory: ".netlify", entry: "v1/functions/server/server.mjs", packaging: "none" },
    runtime: "node",
    services: {
      blob: { driver: "netlify-blobs", guarantee: "native", supported: true },
      browser: unsupported("Netlify has no built-in Browser Provider."),
      queue: { driver: "netlify", guarantee: "native", supported: true },
      rateLimit: unsupported("Netlify has no built-in distributed Rate Limit driver."),
      realtime: unsupported("Netlify has no shared room authority for Realtime."),
      sandbox: unsupported("Netlify has no built-in isolated Sandbox Provider."),
    },
  },
  node: {
    host: "node",
    nitroPreset: "node-server",
    output: { directory: ".output", entry: "server/index.mjs", packaging: "none" },
    runtime: "node",
    services: {
      blob: { driver: "fs", guarantee: "single-host", supported: true },
      browser: { driver: "local", guarantee: "single-host", supported: true },
      queue: { driver: "local", guarantee: "single-host", supported: true },
      rateLimit: { driver: "memory", guarantee: "process-local", supported: true },
      realtime: { driver: "node", guarantee: "native", supported: true },
      sandbox: { driver: "container", guarantee: "single-host", supported: true },
    },
  },
  vercel: {
    host: "vercel",
    nitroPreset: "vercel",
    output: {
      directory: ".vercel/output",
      entry: "functions/__server.func/index.mjs",
      packaging: "none",
    },
    runtime: "node",
    services: {
      blob: { driver: "vercel", guarantee: "native", supported: true },
      browser: { driver: "cdp", guarantee: "native", supported: true },
      queue: { driver: "vercel", guarantee: "native", supported: true },
      rateLimit: { driver: "kv", guarantee: "native", supported: true },
      realtime: { driver: "node", guarantee: "native", supported: true },
      sandbox: { driver: "vercel", guarantee: "native", supported: true },
    },
  },
} as const satisfies Record<ViteHubHost, DeploymentPlan>

export function resolveDeploymentPlan(host: ViteHubHost): DeploymentPlan {
  const plan = plans[host]
  if (!plan) {
    throw buildDiagnostics.INTERNAL_R0001({ message: `Unknown ViteHub host: ${JSON.stringify(host)}.` })
  }
  return plan
}

export function normalizeNitroPreset(value: string): string {
  return value.trim().toLowerCase().replaceAll("_", "-")
}

const serviceOptions = {
  blob: "blob",
  browser: "browser",
  queue: "queue",
  rateLimit: "rateLimit",
  realtime: "realtime",
  sandbox: "sandbox",
} as const satisfies Record<DeploymentService, string>

const stopOptions: Partial<Record<DeploymentService, string>> = { sandbox: "sandbox: { tasks: false }" }

/** The hosts whose Deployment Plan provides `service`, such as `["cloudflare", "vercel"]` for `sandbox`. */
export function hostsProviding(service: DeploymentService): ViteHubHost[] {
  return Object.values(plans).filter(plan => plan.services[service].supported).map(plan => plan.host)
}

/**
 * Throws when the host cannot provide `service`. The fix names the hosts that provide it and how to stop using it.
 * It also includes `driverFix` when the app can choose a driver on this host.
 */
export function assertDeploymentService(plan: DeploymentPlan, service: DeploymentService, { driverFix, importSource }: { driverFix?: string, importSource?: string } = {}): void {
  const policy = plan.services[service]
  if (policy.supported) return
  const option = serviceOptions[service]
  const hosts = new Intl.ListFormat("en", { type: "disjunction" }).format(hostsProviding(service).map(host => JSON.stringify(host)))
  const stopFix = importSource ? `remove the \`${importSource}\` import` : `set \`${stopOptions[service] ?? `${option}: false`}\``
  const hostFix = `Build for ${hosts}, or ${stopFix}.`
  throw buildDiagnostics.INTERNAL_R0002({
    message: `[vitehub] The ${JSON.stringify(plan.host)} host cannot provide \`${option}\`. ${policy.reason}`,
    fix: driverFix ? `${driverFix} Or: ${hostFix}` : hostFix,
  })
}

/** Maps a host name or a Nitro preset name, such as `cloudflare-module` or `node-server`, to its ViteHub host. */
export function hostFromNitroPreset(value?: string | null): ViteHubHost | undefined {
  const normalized = value?.trim().toLowerCase().replaceAll("_", "-")
  if (!normalized) return
  if (normalized === "aws-lambda") return "aws-lambda"
  if (normalized.startsWith("cloudflare")) return "cloudflare"
  if (normalized.startsWith("deno")) return "deno"
  if (normalized.startsWith("netlify")) return "netlify"
  if (normalized === "node" || normalized.startsWith("node-")) return "node"
  if (normalized.startsWith("vercel")) return "vercel"
}

export const providerHosts: ReadonlyArray<readonly [string, ViteHubHost]> = [
  ["WORKERS_CI", "cloudflare"],
  ["NETLIFY", "netlify"],
  ["NOW_BUILDER", "vercel"],
  ["VERCEL", "vercel"],
  ["VERCEL_ENV", "vercel"],
  ["DENO_DEPLOY", "deno"],
  ["DENO_DEPLOYMENT_ID", "deno"],
  ["AWS_LAMBDA_FUNCTION_NAME", "aws-lambda"],
]

const runnerName = /^[a-z\d]+(?:-[a-z\d]+)*$/

/** Whether `value` can name a runner, such as `"home"`. The name becomes part of a systemd unit name. */
export function isRunnerName(value: unknown): value is string {
  return typeof value === "string" && runnerName.test(value)
}

/** Returns the runner that `VITEHUB_RUNNER` builds for, or `undefined` in a build of the app. */
export function resolveBuildRunner(env: Record<string, string | undefined> = process.env): string | undefined {
  const runner = env.VITEHUB_RUNNER?.trim()
  if (!runner) return
  if (!isRunnerName(runner)) throw buildDiagnostics.INTERNAL_RUNNER_NAME_INVALID({ runner })
  return runner
}

/**
 * Returns the ViteHub host that this process builds or runs on, or `undefined` when no variable names a host.
 * The order is `VITEHUB_HOST`, `NITRO_PRESET`, `SERVER_PRESET`, then the provider variables:
 * `WORKERS_CI` (Cloudflare Workers Builds), `NETLIFY`, `NOW_BUILDER`, `VERCEL` or `VERCEL_ENV`, `DENO_DEPLOY` or `DENO_DEPLOYMENT_ID`, then `AWS_LAMBDA_FUNCTION_NAME`.
 * `vitehub()` uses this result when `host` is omitted, and `"node"` when it is `undefined`.
 */
export function detectHost(env: Record<string, string | undefined> = process.env): ViteHubHost | undefined {
  for (const name of ["VITEHUB_HOST", "NITRO_PRESET", "SERVER_PRESET"]) {
    const host = hostFromNitroPreset(env[name])
    if (host) return host
  }
  return providerHosts.find(([name]) => env[name]?.trim())?.[1]
}

/**
 * Returns the provider variable that names another host than `host`, such as `VERCEL` when `host` is `"node"`.
 * Returns `undefined` when `VITEHUB_HOST`, `NITRO_PRESET`, or `SERVER_PRESET` names a host, because that variable
 * selects the host on purpose.
 */
export function findProviderHostConflict(host: ViteHubHost, env: Record<string, string | undefined> = process.env): { host: ViteHubHost, variable: string } | undefined {
  if (["VITEHUB_HOST", "NITRO_PRESET", "SERVER_PRESET"].some(name => hostFromNitroPreset(env[name]))) return
  const provider = providerHosts.find(([name]) => env[name]?.trim())
  if (provider && provider[1] !== host) return { host: provider[1], variable: provider[0] }
}

/**
 * Returns the host that `vitehub()` builds for. `vitehub deploy --host` sets `VITEHUB_HOST` with
 * `VITEHUB_HOST_SOURCE=cli`, and that host wins over the `host` option. Otherwise the `host` option wins, then
 * `detectHost()`, then `"node"`. A runner build is always for `"node"`.
 */
export function resolveBuildHost(configured: ViteHubHost | undefined, env: Record<string, string | undefined> = process.env): ViteHubHost {
  if (resolveBuildRunner(env)) return "node"
  const fromCli = env.VITEHUB_HOST_SOURCE === "cli" ? hostFromNitroPreset(env.VITEHUB_HOST) : undefined
  return fromCli ?? configured ?? detectHost(env) ?? "node"
}
