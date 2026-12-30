/*
 * Apply Agent Capability tool transforms while preserving MCP tool provenance
 * and original tool name mappings in O(T) time per transform.
 */

import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { inspectMcpToolProvenance } from "../tool-inspection.ts"
import { copyToolMetadataWithOverrides, copyToolWithOverrides } from "../tool-runtime.ts"
import { isRuntimeRecord } from "./runtime-type.ts"
import type { AgentToolInspection, AgentToolSet, AgentToolTransform } from "../types.ts"

function withMcpMetadata(metadata: unknown, source: NonNullable<AgentToolInspection["mcp"]>): Record<string, unknown> {
  const value = isRuntimeRecord(metadata) ? metadata : {}
  return copyToolMetadataWithOverrides(value, { mcpServer: source.server, originalName: source.name })
}

function withMcpToolProvenance(tool: AgentToolSet[string], source: NonNullable<AgentToolInspection["mcp"]>): AgentToolSet[string] {
  const definition = copyToolWithOverrides(tool, {})
  let metadataDescriptor: PropertyDescriptor | undefined
  for (let owner: object | null = definition; owner && !metadataDescriptor; owner = Object.getPrototypeOf(owner)) {
    metadataDescriptor = Object.getOwnPropertyDescriptor(owner, "metadata")
  }
  const descriptor = metadataDescriptor ?? { configurable: true, enumerable: true, writable: true }
  const attributedMetadata: PropertyDescriptor = "get" in descriptor || "set" in descriptor
    ? { ...descriptor, get(this: AgentToolSet[string]) { return withMcpMetadata(descriptor.get?.call(this), source) } }
    : { ...descriptor, value: withMcpMetadata(descriptor.value, source) }
  return Object.create(Object.getPrototypeOf(definition), {
    ...Object.getOwnPropertyDescriptors(definition),
    metadata: attributedMetadata,
  })
}

export async function applyCapabilityToolTransforms(
  tools: AgentToolSet | undefined,
  transforms: AgentToolTransform[] = [],
): Promise<{ tools: AgentToolSet | undefined, originalNames: Map<string, string> }> {
  let current = tools
  let originalNames = new Map(Object.keys(tools ?? {}).map(name => [name, name]))
  for (const transform of transforms) {
    const previous = new Map<string, AgentToolInspection["mcp"]>()
    const previousByMcpOrigin = new Map<string, Map<string, string>>()
    const localTools = new Set<AgentToolSet[string]>()
    const objectNames = new Map<AgentToolSet[string], string>()
    if (current) {
      const copiedEntries: Array<[string, AgentToolSet[string]]> = []
      for (const [name, tool] of Object.entries(current)) {
        const cloned = copyToolWithOverrides(tool, {})
        copiedEntries.push([name, cloned])
        const origin = inspectMcpToolProvenance(cloned)
        previous.set(name, origin)
        if (origin) {
          let byName = previousByMcpOrigin.get(origin.server)
          if (!byName) previousByMcpOrigin.set(origin.server, byName = new Map())
          if (!byName.has(origin.name)) byName.set(origin.name, name)
        }
        else localTools.add(cloned)
        objectNames.set(cloned, originalNames.get(name) ?? name)
      }
      current = Object.fromEntries(copiedEntries)
    }
    const transformed = await transform(current)
    if (!transformed) {
      current = transformed
      originalNames = new Map()
      continue
    }
    let removesMcpTools = false
    for (const [name, origin] of previous) {
      if (origin && !Object.hasOwn(transformed, name)) {
        removesMcpTools = true
        break
      }
    }
    const transformedEntries = Object.entries(transformed)
    const provenances: Array<AgentToolInspection["mcp"]> = []
    const unattributedNames: string[] = []
    for (const [name, tool] of transformedEntries) {
      const mcp = inspectMcpToolProvenance(tool)
      provenances.push(mcp)
      if (removesMcpTools && !previous.has(name) && !localTools.has(tool) && !mcp) unattributedNames.push(name)
    }
    if (unattributedNames.length) throw agentDiagnostics.AGENT_R0923({ names: unattributedNames })
    const transformedNames = new Map<string, string>()
    const nextEntries: Array<[string, AgentToolSet[string]]> = []
    for (let index = 0; index < transformedEntries.length; index++) {
      const [name, tool] = transformedEntries[index]!
      const mcp = provenances[index]
      const previousMcpName = mcp ? previousByMcpOrigin.get(mcp.server)?.get(mcp.name) : undefined
      transformedNames.set(name, objectNames.get(tool) ?? originalNames.get(previousMcpName ?? name) ?? name)
      const source = previous.get(name)
      nextEntries.push([name, !source || mcp ? tool : withMcpToolProvenance(tool, source)])
    }
    current = Object.fromEntries(nextEntries)
    originalNames = transformedNames
  }
  return { tools: current, originalNames }
}
