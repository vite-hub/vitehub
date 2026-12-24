import { encodeNameHex } from "@vite-hub/internal/integrations/hex"

import type { DiscoveredWorkflowDefinition } from "../types.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"

const cloudflareWorkflowNameMaxLength = 64

export function isCloudflareInstanceNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  try {
    const message: unknown = Reflect.get(error, "message")
    return typeof message === "string" && message.includes("instance.not_found")
  }
  catch {
    return false
  }
}

function shortHash(value: string): string {
  let hash = 0xcbf29ce484222325n
  for (const char of value) {
    hash ^= BigInt(char.codePointAt(0) || 0)
    hash = BigInt.asUintN(64, hash * 0x100000001b3n)
  }
  return hash.toString(16).padStart(16, "0")
}

function workflowClassPrefix(name: string): string {
  return name
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map(segment => `${segment.charAt(0).toUpperCase()}${segment.slice(1)}`)
    .join("")
    || "Default"
}

export function getCloudflareWorkflowBindingName(name: string): string {
  return `WORKFLOW_${encodeNameHex(name).toUpperCase()}`
}

/**
 * The Cloudflare Workflow name of a Definition. Cloudflare keeps one Workflow per name in an account, so `namePrefix`
 * keeps the Workflows of two apps apart. Without it, the name is the one that deployed apps already use.
 */
export function getCloudflareWorkflowName(name: string, namePrefix = ""): string {
  const fullName = `${namePrefix}workflow--${encodeNameHex(name)}`
  if (fullName.length <= cloudflareWorkflowNameMaxLength) {
    return fullName
  }

  const hash = shortHash(namePrefix ? JSON.stringify([namePrefix, name]) : name)
  return `${fullName.slice(0, cloudflareWorkflowNameMaxLength - "-".length - hash.length)}-${hash}`
}

export function getCloudflareWorkflowClassName(name: string): string {
  return `ViteHub${workflowClassPrefix(name)}${shortHash(name)}Workflow`
}

interface CloudflareWorkflowBindingDescriptor {
  binding: string
  class_name: string
  name: string
}

export function createCloudflareWorkflowBindings(
  definitions: DiscoveredWorkflowDefinition[],
  options: { binding?: string, name?: string, namePrefix?: string } | false | undefined,
): CloudflareWorkflowBindingDescriptor[] | undefined {
  if (!definitions.length) {
    return undefined
  }
  const configurable = definitions.filter(definition => definition.source !== "agent-workflow-recovery")
  if (configurable.length > 1 && options && (options.binding || options.name)) {
    throw workflowErrorDiagnostics.WORKFLOW_R0001({ message: "Cloudflare workflow binding and name overrides are only supported when one workflow is discovered." })
  }
  const namePrefix = options ? options.namePrefix : undefined
  return definitions.map(definition => ({
    binding: configurable.length === 1 && configurable[0] === definition && options ? options.binding || getCloudflareWorkflowBindingName(definition.name) : getCloudflareWorkflowBindingName(definition.name),
    class_name: getCloudflareWorkflowClassName(definition.name),
    name: configurable.length === 1 && configurable[0] === definition && options ? options.name || getCloudflareWorkflowName(definition.name, namePrefix) : getCloudflareWorkflowName(definition.name, namePrefix),
  }))
}
