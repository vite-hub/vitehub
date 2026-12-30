import { agentDiagnostics } from "./runtime-diagnostics.ts"
import { withValibotJsonSchema } from "@vite-hub/internal/valibot"

import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { copyToolWithOverrides } from "./tool-runtime.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { AgentToolSchema, AgentToolSet } from "./types.ts"

type JsonStandardSchema = AgentToolSchema & StandardJSONSchemaV1

const cachedValibotToolSchemas = new WeakMap<object, AgentToolSchema>()

function cloneJsonSchemaValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(cloneJsonSchemaValue)
  const clone: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    const clonedEntry = cloneJsonSchemaValue(entry)
    if (key === "__proto__") {
      Object.defineProperty(clone, key, { configurable: true, enumerable: true, value: clonedEntry, writable: true })
    }
    else {
      clone[key] = clonedEntry
    }
  }
  return clone
}

function memoizeValibotConverter(
  convert: StandardJSONSchemaV1.Props["jsonSchema"]["input"],
): StandardJSONSchemaV1.Props["jsonSchema"]["input"] {
  let cached: Record<string, unknown> | undefined
  return (request) => {
    if (request.libraryOptions !== undefined) return convert(request)
    cached ??= convert(request)
    // SAFETY: cloneJsonSchemaValue preserves the JSON Schema record shape while isolating callers from shared mutations.
    return cloneJsonSchemaValue(cached) as Record<string, unknown>
  }
}

/** Recognize own markers, with bounded lazy initialization for Zod 4 schemas. */
export function hasAgentToolStandardSchema(schema: AgentToolSchema | Record<string, unknown>): boolean {
  try {
    if (Object.hasOwn(schema, "~standard")) return true
    const zod: unknown = Object.getOwnPropertyDescriptor(schema, "_zod")?.value
    if (!isRuntimeRecord(zod)) return false
    const traits: unknown = Object.getOwnPropertyDescriptor(zod, "traits")?.value
    if (!(traits instanceof Set) || !traits.has("$ZodType")) return false
    Reflect.get(schema, "~standard")
    return Object.hasOwn(schema, "~standard")
  }
  catch {
    return false
  }
}

/** Add JSON Schema conversion to Valibot's Standard Schema validation contract. Providers get draft-07. */
export function withAgentToolJsonSchema<TSchema extends AgentToolSchema>(schema: TSchema): TSchema {
  if (!hasAgentToolStandardSchema(schema)) return schema
  const standard = schema["~standard"]
  if (!standard) return schema
  // SAFETY: The own marker is checked above; JSON Schema conversion is optional on Standard Schema.
  const converts = Object.hasOwn(standard, "jsonSchema") && Boolean((standard as Partial<StandardJSONSchemaV1["~standard"]>).jsonSchema)
  if (converts || standard.vendor !== "valibot") return schema
  // SAFETY: Valibot exposes async metadata; ownership is checked before reading this optional field.
  if (Object.hasOwn(schema, "async") && (schema as { async?: unknown }).async === true) {
    throw agentDiagnostics.AGENT_TOOL_SCHEMA_ASYNC_VALIBOT()
  }
  const existing = cachedValibotToolSchemas.get(schema)
  // SAFETY: The WeakMap stores the exact converted wrapper produced for this schema identity.
  if (existing) return existing as TSchema
  // SAFETY: The own `~standard` marker above makes this branch of AgentToolSchema a Standard Schema.
  const wrapped = withValibotJsonSchema(schema as TSchema & StandardSchemaV1, { target: "draft-07" })
  if (wrapped === schema) return schema
  // SAFETY: withValibotJsonSchema attaches Standard JSON Schema input and output converters when it returns a copy.
  const wrappedStandard = (wrapped as JsonStandardSchema)["~standard"]
  const frozenJsonSchema = Object.freeze({
    input: memoizeValibotConverter(wrappedStandard.jsonSchema.input),
    output: memoizeValibotConverter(wrappedStandard.jsonSchema.output),
  })
  const cachedWrapper: TSchema = {
    ...wrapped,
    "~standard": Object.freeze({
      ...wrappedStandard,
      jsonSchema: frozenJsonSchema,
    }),
  }
  Object.freeze(cachedWrapper)
  cachedValibotToolSchemas.set(schema, cachedWrapper)
  return cachedWrapper
}

function aiSdkJsonSchema(schema: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!Reflect.get(schema, Symbol.for("vercel.ai.schema"))) return
  const jsonSchema: unknown = Reflect.get(schema, "jsonSchema")
  return isRuntimeRecord(jsonSchema) ? jsonSchema : undefined
}

export function agentToolJsonSchema(schema: AgentToolSchema | undefined, direction: "input" | "output"): Record<string, unknown> | undefined {
  if (!schema) return
  const normalized = withAgentToolJsonSchema(schema)
  if (!Object.hasOwn(normalized, "~standard") || !normalized["~standard"]) {
    // SAFETY: The alternate AgentToolSchema branch is a JSON Schema object or an AI SDK schema wrapper.
    const schemaObject = normalized as Record<string, unknown>
    return aiSdkJsonSchema(schemaObject) ?? schemaObject
  }
  // SAFETY: The own Standard Schema marker is checked above; optional conversion metadata is checked below.
  const standard = (normalized as JsonStandardSchema)["~standard"]
  if (!Object.hasOwn(standard, "jsonSchema") || !standard.jsonSchema) return
  const jsonSchema = standard.jsonSchema[direction]
  return typeof jsonSchema === "function" ? jsonSchema({ target: "draft-07" }) : undefined
}

export function withAgentToolJsonSchemas<TTools extends AgentToolSet>(tools: TTools): TTools {
  let changed = false
  const next: Record<string, AgentToolSet[string]> = Object.create(null)
  for (const [name, tool] of Object.entries(tools)) {
    const overrides: Pick<AgentToolSet[string], "inputSchema" | "outputSchema"> = {}
    let toolChanged = false
    const inputSchema = tool.inputSchema
    if (inputSchema) {
      const normalized = withAgentToolJsonSchema(inputSchema)
      if (normalized !== inputSchema) {
        overrides.inputSchema = normalized
        toolChanged = true
      }
    }
    const outputSchema = tool.outputSchema
    if (outputSchema) {
      const normalized = withAgentToolJsonSchema(outputSchema)
      if (normalized !== outputSchema) {
        overrides.outputSchema = normalized
        toolChanged = true
      }
    }
    if (toolChanged) {
      next[name] = copyToolWithOverrides(tool, overrides)
      changed = true
    }
    else {
      next[name] = tool
    }
  }
  // SAFETY: Tool names and handlers are preserved; only schema objects gain JSON Schema conversion.
  return changed ? next as TTools : tools
}
