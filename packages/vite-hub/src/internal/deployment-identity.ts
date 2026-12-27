import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { cloudflareResourceScope } from "@vite-hub/internal/build/vite"
import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { readLinkedProject } from "./linked-project.ts"

type DeploymentIdentitySource = "WRANGLER_CI_OVERRIDE_NAME" | "package.json" | "root" | "vitehub.name"

export interface DeploymentIdentity {
  name: string
  source: DeploymentIdentitySource
}

function normalizeDeploymentName(value: string | undefined): string | undefined {
  return value
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || undefined
}

function packageName(root?: string): string | undefined {
  let directory = resolve(process.cwd(), root || ".")
  while (true) {
    const manifestPath = join(directory, "package.json")
    if (existsSync(manifestPath)) {
      const name = JSON.parse(readFileSync(manifestPath, "utf8")).name
      if (typeof name === "string" && name.trim()) return name
    }
    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

export function resolveDeploymentIdentity(
  root: string | undefined,
  configuredName: string | undefined,
  workersBuildsName?: string,
): DeploymentIdentity {
  const configured = normalizeDeploymentName(configuredName)
  if (configuredName !== undefined && !configured) {
    throw viteHubErrorDiagnostics.VITE_HUB_R0076({ message: "[vitehub] vitehub name must contain at least one letter or number." })
  }
  const workersBuilds = normalizeDeploymentName(workersBuildsName)
  if (workersBuildsName?.trim() && !workersBuilds) {
    throw viteHubErrorDiagnostics.VITE_HUB_R0077({ message: "[vitehub] WRANGLER_CI_OVERRIDE_NAME must contain at least one letter or number." })
  }
  if (configured && workersBuilds && configured !== workersBuilds) {
    throw viteHubErrorDiagnostics.VITE_HUB_R0078({ message: `[vitehub] deployment identity ${JSON.stringify(configured)} conflicts with WRANGLER_CI_OVERRIDE_NAME=${JSON.stringify(workersBuildsName)}.` })
  }
  if (configured) return { name: configured, source: "vitehub.name" }
  if (workersBuilds) return { name: workersBuilds, source: "WRANGLER_CI_OVERRIDE_NAME" }
  const manifestName = normalizeDeploymentName(packageName(root))
  if (manifestName) return { name: manifestName, source: "package.json" }
  return {
    name: normalizeDeploymentName(basename(resolve(process.cwd(), root || "."))) || "vitehub",
    source: "root",
  }
}

export function resolveCloudflareNames(identity: DeploymentIdentity, projectRoot: string, workersBuildsName: string | undefined): { worker: string | undefined, resourceScope: string } {
  const worker = workersBuildsName?.trim()
  if (worker) return { worker, resourceScope: identity.name }
  const linked = readLinkedProject(projectRoot, "cloudflare")
  if (!linked) return { worker: undefined, resourceScope: identity.name }
  const linkedScope = linked.name === cloudflareResourceScope(identity.name) ? identity.name : linked.name
  return { worker: linked.name, resourceScope: normalizeDeploymentName(linked.resourceScope ?? linkedScope) ?? identity.name }
}
