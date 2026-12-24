import { isPlaceholderCloudflareId, wranglerEntrySpecs } from "@vite-hub/internal/build/cloudflare"
import { shellArgument } from "@vite-hub/internal/shell-quote"
import { defineGrant } from "@vite-hub/runtime/internal/grant"

import { cliErrorDiagnostics } from "../../error-diagnostics.ts"
import { setupExitCodes, setupFailure } from "../envelope.ts"
import { previewBindings } from "./cloudflare.ts"
import { isRecord, optionalString } from "./host.ts"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { BuildOutput } from "../build-output.ts"
import type { DeployHost } from "./host.ts"

export interface PreviewResource {
  resource: string
  status: "shared" | "separate" | "unverified"
  reason: string
}

const bindings = [
  { path: ["d1_databases"], identity: "binding", resource: ["database_id"] },
  ...wranglerEntrySpecs.filter(spec => spec.path[0] !== "migrations" && spec.path[1] !== "consumers"),
]
const kinds = new Map([["d1_databases", "d1"], ["kv_namespaces", "kv"], ["r2_buckets", "r2"], ["queues", "queue"]])
const knownSections = new Set(bindings.map(spec => spec.path[0]))

function entries(config: Record<string, unknown>, path: readonly string[]) {
  let value: unknown = config
  for (const key of path) value = isRecord(value) ? value[key] : undefined
  return Array.isArray(value) ? value.filter(isRecord) : []
}

async function workerResources(outputDir: string, environment: string | undefined): Promise<PreviewResource[]> {
  const { config, previews, wranglerConfig } = await previewBindings(outputDir, environment)
  const resources: PreviewResource[] = []
  const productionEnv = isRecord(wranglerConfig.env) ? wranglerConfig.env.production : undefined
  const defaults = isRecord(productionEnv) ? [wranglerConfig, productionEnv] : [wranglerConfig]
  const production = previews ? [...defaults, config] : defaults
  const bound = previews ?? config
  for (const { path, identity, resource } of bindings) {
    const kind = kinds.get(path[0]!) ?? path[0]!
    const fields = typeof identity === "string" ? [identity] : identity
    const targets = production.flatMap(base => entries(base, path)).map(entry => optionalString(entry[resource[0]!])?.trim())
    for (const entry of entries(bound, path)) {
      const name = fields.map(field => optionalString(entry[field])).find(Boolean)
      if (!name) continue
      const key = `${kind}:${name}`
      const target = optionalString(entry[resource[0]!])?.trim()
      if (!previews && defaults.includes(config)) {
        resources.push({ resource: key, status: "shared", reason: "Worker versions use the deployment bindings. Wrangler preview fields do not apply." })
      }
      else if (target && targets.includes(target)) {
        resources.push({ resource: key, status: "shared", reason: previews ? "The `previews` binding selects a production target." : "Worker versions use the deployment bindings. Wrangler preview fields do not apply." })
      }
      else if (["d1", "kv", "r2", "queue"].includes(kind) && target && !isPlaceholderCloudflareId(target) && targets.length && targets.every(id => id && !isPlaceholderCloudflareId(id))) {
        resources.push({ resource: key, status: "separate", reason: previews ? "The `previews` binding uses a different target from the production bindings in this build." : "The named environment uses a different target from the production bindings in this build." })
      }
      else {
        resources.push({ resource: key, status: "unverified", reason: "The build cannot establish a separate production target." })
      }
    }
  }
  for (const section of Object.keys(bound)) {
    if (knownSections.has(section)) continue
    for (const entry of entries(bound, [section])) {
      const name = optionalString(entry.binding)
      if (name) resources.push({ resource: `${section}:${name}`, status: "unverified", reason: "The build cannot establish a separate production target for this binding." })
    }
  }
  return resources
}

const previewGrant = defineGrant("vitehub.cli.preview", (output: BuildOutput) => output)
export const consumePreview = previewGrant.consume

export async function checkPreviewResources(host: DeployHost, output: BuildOutput, allowed: string[], context: ViteHubCliContext) {
  const resources = host === "cloudflare" ? await workerResources(output.outputDir, context.env.CLOUDFLARE_ENV) : []
  resources.push(...output.writeTargets ?? [])
  if (host === "netlify" && !output.writeTargets) {
    resources.push({ resource: "blob:netlify", status: "unverified", reason: "The build does not record Netlify Blob write targets. Rebuild to check whether it uses a site-wide store." })
  }
  for (const entry of output.env) {
    const name = entry.names[0]
    if (!name) continue
    const vercelBlob = host === "vercel" && entry.names.some(value => value === "BLOB_STORE_ID" || value === "BLOB_READ_WRITE_TOKEN")
    for (const owner of vercelBlob ? ["blob"] : entry.owners ?? []) {
      if (!["database", "blob", "kv", "queue"].includes(owner) || name === "VITEHUB_SECRET") continue
      if (owner === "queue" && (name === "QUEUE_WORKERS" || (host === "vercel" && name === "QUEUE_REGION"))) continue
      resources.push({
        resource: `${owner}:${name}`,
        status: "unverified",
        reason: vercelBlob ? "One Vercel Blob store can be connected to both preview and production." : "Environment names cannot prove that the two stages write to different resources.",
      })
    }
  }
  const blocked = resources.filter(item => item.status !== "separate" && !allowed.includes(item.resource))
  const describe = (item: PreviewResource) => `${item.resource} (${item.status}). ${item.reason}`
  if (blocked.length) {
    const flags = blocked.map(item => `--allow-shared ${shellArgument(item.resource)}`).join(" ")
    throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_PREVIEW_RESOURCES({ flags, targets: resources.map(describe).join(" ") }), setupExitCodes.conflict, { data: { previewResources: resources } })
  }
  for (const item of resources) context.stderr.write(`Preview: ${describe(item)}\n`)
  return previewGrant.issue(output, { resources })
}
