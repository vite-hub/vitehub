import type { DeploymentPlan, DeploymentService, ViteHubHost } from "@vite-hub/internal/deployment"
import { assertDeploymentService } from "@vite-hub/internal/deployment"
import type { FeatureId } from "@vite-hub/internal/features"
import { featureSupport } from "@vite-hub/internal/features"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"

/**
 * The warning for `browser` on a host without a built-in Browser provider. The build continues, and the server uses the
 * provider that `BROWSER_CDP_URL` or `BROWSER_EXECUTABLE_PATH` names at runtime.
 */
export function browserProviderWarning(host: ViteHubHost, browser: unknown): ReturnType<typeof viteHubErrorDiagnostics.VITE_HUB_BROWSER_PROVIDER_FROM_ENV> | undefined {
  if (!browser || featureSupport("browser", host).level === "native") return
  if (process.env.BROWSER_CDP_URL || process.env.BROWSER_EXECUTABLE_PATH) return
  return viteHubErrorDiagnostics.VITE_HUB_BROWSER_PROVIDER_FROM_ENV({ host })
}

/**
 * The Email driver that `email: true` selects: the host driver from the catalog, or `log` when the host has none.
 * A production build with `log` fails in `assertEmailBuildDriver()`.
 */
export function defaultEmailDriver(host: ViteHubHost): "cloudflare" | "log" {
  const support = featureSupport("email", host)
  return support.level === "native" && support.driver === "cloudflare" ? "cloudflare" : "log"
}

/** Throws when a production build has `email: true` on a host that has no default Email provider. */
export function assertEmailBuildDriver(host: ViteHubHost, email: unknown): void {
  if (email !== true || defaultEmailDriver(host) !== "log") return
  throw viteHubErrorDiagnostics.VITE_HUB_R0089({ message: `[vitehub] \`email: true\` has no default provider on the "${host}" host. \`vite dev\` keeps each message in the development outbox, but a production build must send real email.` })
}

/** The Deployment Plan services that the app can ask ViteHub to select from the host, and their features. */
const serviceFeatures = {
  blob: "blob",
  queue: "queue",
  rateLimit: "rateLimit",
  sandbox: "sandboxTask",
} as const satisfies Partial<Record<DeploymentService, FeatureId>>

export type HostSelectedService = keyof typeof serviceFeatures

/**
 * Throws when the host has no provider for `service`, which the app asks ViteHub to select. The catalog decides, and
 * the Deployment Plan gives the reason in the error. A parity test keeps the two in agreement.
 */
export function assertHostService(plan: DeploymentPlan, service: HostSelectedService, importSource?: string): void {
  const support = featureSupport(serviceFeatures[service], plan.host)
  if (support.level === "native") return
  assertDeploymentService(plan, service, { driverFix: support.level === "explicit" ? support.detail : undefined, importSource })
}
