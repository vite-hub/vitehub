import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { parseDuration, type Duration } from '@vite-hub/runtime/duration'
import { relativeDefinitionFile } from '@vite-hub/internal/inspect'

import { defaultCloudflareSandboxBinding, defaultCloudflareSandboxClassName, type CloudflareSandboxEntrypointOptions } from './cloudflare'
import { extractSandboxTaskDefinitionMetadata } from './definition-options'
import { discoverSandboxTaskDefinitions, type DiscoveredSandboxTaskDefinition } from './discovery'
import { DEFAULT_SANDBOX_TASK_TIMEOUT_MS } from './runtime/provider-resolution'
import { describeCloudflareInstanceType, type CloudflareInstanceType } from './size'

import type { ViteHubConsoleSectionContribution } from '@vite-hub/internal/console'
import type { ViteHubDefinitionSummary, ViteHubResourceSummary } from '@vite-hub/internal/inspect'

export interface SandboxTaskInspectionOptions {
  projectRoot: string
  rootDir: string
}

async function readManifestTimeout(packageRoot: string): Promise<unknown> {
  try {
    const manifest: unknown = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
    const vitehub: unknown = typeof manifest === 'object' && manifest !== null ? Reflect.get(manifest, 'vitehub') : undefined
    const sandboxTask: unknown = typeof vitehub === 'object' && vitehub !== null ? Reflect.get(vitehub, 'sandboxTask') : undefined
    return typeof sandboxTask === 'object' && sandboxTask !== null ? Reflect.get(sandboxTask, 'timeout') : undefined
  }
  catch {
    return undefined
  }
}

async function declaredTimeout(definition: DiscoveredSandboxTaskDefinition): Promise<unknown> {
  if (definition.kind === 'package-entry')
    return await readManifestTimeout(dirname(definition.handler))
  try {
    return (await extractSandboxTaskDefinitionMetadata(definition.handler))?.options?.timeout
  }
  catch {
    return undefined
  }
}

function formatTimeout(milliseconds: number) {
  return milliseconds % 1000 === 0 ? `${milliseconds / 1000} s` : `${milliseconds} ms`
}

async function describeTimeout(definition: DiscoveredSandboxTaskDefinition) {
  const timeout = await declaredTimeout(definition)
  if (timeout === undefined)
    return `${formatTimeout(DEFAULT_SANDBOX_TASK_TIMEOUT_MS)} (default)`
  try {
    // SAFETY: A bad value is shown as invalid by the catch below.
    return formatTimeout(parseDuration(timeout as Duration, 'timeout'))
  }
  catch {
    return `invalid: ${JSON.stringify(timeout)}`
  }
}

/** Lists Sandbox Task Definitions and package entries, with the run timeout of each, as serializable inspection summaries. */
export async function inspectSandboxTaskDefinitions(options: SandboxTaskInspectionOptions): Promise<ViteHubDefinitionSummary[]> {
  return await Promise.all(discoverSandboxTaskDefinitions({ rootDir: options.rootDir }).map(async definition => ({
    fields: [
      { label: 'Kind', value: definition.kind === 'package-entry' ? 'Package entry' : 'Definition' },
      { label: 'Timeout', value: await describeTimeout(definition) },
    ],
    file: relativeDefinitionFile(options.projectRoot, definition.handler),
    name: definition.name,
    source: definition.source,
  })))
}

/** The Cloudflare build options, and the instance type and limit that the generated containers entry holds. */
export type SandboxTaskResourceInspectionOptions = CloudflareSandboxEntrypointOptions & {
  instanceType?: CloudflareInstanceType
}

function describeCloudflareSandboxTaskSize(options: SandboxTaskResourceInspectionOptions) {
  const instanceType = options.instanceType === undefined
    ? undefined
    : describeCloudflareInstanceType(options.instanceType)?.label ?? JSON.stringify(options.instanceType)
  return [
    instanceType ? `Instance type ${instanceType}` : '',
    options.maxInstances ? `at most ${options.maxInstances} instances` : '',
  ].filter(Boolean).join(', ')
}

/** Lists the Cloudflare Durable Object and Container that run every Sandbox Task. Reads build options only. */
export function inspectSandboxTaskResources(options: SandboxTaskResourceInspectionOptions): ViteHubResourceSummary[] {
  const binding = options.binding || defaultCloudflareSandboxBinding
  const className = options.className || defaultCloudflareSandboxClassName
  const size = describeCloudflareSandboxTaskSize(options)
  return [
    {
      binding,
      definition: 'Sandbox Tasks',
      host: 'cloudflare',
      kind: 'cloudflare-durable-object',
      name: className,
      note: 'One Durable Object for each Sandbox ID. It starts the Container. Wrangler creates the class from the migration in the generated wrangler.json.',
      owner: 'sandbox',
      source: 'name',
    },
    {
      definition: 'Sandbox Tasks',
      host: 'cloudflare',
      kind: 'cloudflare-container',
      name: options.name || className,
      note: `Wrangler builds the image from the containers entry of class ${className} in the generated wrangler.json.${size ? ` ${size}.` : ''}`,
      owner: 'sandbox',
      ...(options.name ? { source: 'name' as const } : {}),
    },
  ]
}

/** Console section that lists discovered Sandbox Task Definitions. `vitehub inspect definitions` reads the same data. */
export const sandboxTaskConsoleSection: ViteHubConsoleSectionContribution<SandboxTaskInspectionOptions> = {
  description: 'Inspect discovered Sandbox Task Definitions without starting runtime resources.',
  icon: 'i-vitehub-sandbox',
  id: 'sandbox-tasks',
  label: 'Sandbox tasks',
  read: inspectSandboxTaskDefinitions,
  view: {
    kind: 'definition-catalog',
    notice: 'Running Sandbox Tasks, files, processes, logs, ports, and lifecycle state are not included in this build-time catalog.',
  },
}
