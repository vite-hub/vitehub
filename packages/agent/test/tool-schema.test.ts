import { jsonSchema } from "ai"
import type { JSONSchema7 } from "json-schema"
import { expect, it, vi } from "vitest"
import * as v from "valibot"
import { z } from "zod"

import { prepareAgentTools } from "../src/tool-runtime.ts"
import { inspectAgentTools } from "../src/tool-inspection.ts"
import { agentToolJsonSchema, withAgentToolJsonSchema, withAgentToolJsonSchemas } from "../src/tool-schema.ts"

it("converts Valibot input for provider and inspection while preserving validation", async () => {
  const schema = v.object({ message: v.pipe(v.string(), v.trim(), v.minLength(1)) })
  const tools = withAgentToolJsonSchemas({ send_message: { name: "send_message", inputSchema: schema } })
  expect(agentToolJsonSchema(tools.send_message.inputSchema, "input")).toMatchObject({
    properties: { message: { minLength: 1, type: "string" } },
    required: ["message"],
    type: "object",
  })
  expect(inspectAgentTools(tools)?.[0]?.inputSchema).toMatchObject({ type: "object" })
  expect(await tools.send_message.inputSchema["~standard"].validate({ message: " roast " })).toMatchObject({ value: { message: "roast" } })
})

it("uses Zod's Standard JSON Schema conversion directly", async () => {
  const schema = z.object({ message: z.string().min(1) })
  expect(inspectAgentTools({ send_message: { inputSchema: schema } })?.[0]?.inputSchema).toMatchObject({
    properties: { message: { minLength: 1, type: "string" } },
    required: ["message"],
    type: "object",
  })
  expect(withAgentToolJsonSchema(schema)).toBe(schema)
  expect(agentToolJsonSchema(schema, "input")).toMatchObject({
    properties: { message: { minLength: 1, type: "string" } },
    required: ["message"],
    type: "object",
  })
  expect(await schema["~standard"].validate({ message: "roast" })).toMatchObject({ value: { message: "roast" } })
})

it("ignores inherited schema discriminators", () => {
  const schema = Object.assign(Object.create({
    "~standard": {
      jsonSchema: {
        input: () => ({ type: "string" }),
      },
    },
  }), {
    properties: { message: { type: "string" } },
    type: "object",
  })

  expect(withAgentToolJsonSchema(schema as never)).toBe(schema)
  expect(agentToolJsonSchema(schema as never, "input")).toEqual({
    properties: { message: { type: "string" } },
    type: "object",
  })
  expect(inspectAgentTools({ send_message: { inputSchema: schema } })?.[0]?.inputSchema).toEqual({
    properties: { message: { type: "string" } },
    type: "object",
  })
})

it("ignores inherited Standard JSON Schema converters", () => {
  const inheritedJsonSchema = {
    input: () => ({ type: "string" }),
  }
  const schema = Object.assign({
    "~standard": Object.create({ jsonSchema: inheritedJsonSchema }),
    properties: { message: { type: "string" } },
    type: "object",
  })

  expect(agentToolJsonSchema(schema as never, "input")).toBeUndefined()
  expect(inspectAgentTools({ send_message: { inputSchema: schema } })?.[0]?.inputSchema).toBeUndefined()
})

it.each(["getter", "proxy"])("ignores inherited marker %s access without side effects", (kind) => {
  const read = vi.fn(() => { throw new Error("Inherited marker must not be read") })
  const jsonSchema = { properties: { message: { type: "string" } }, type: "object" }
  const schema = kind === "getter"
    ? Object.assign(Object.create(Object.defineProperty({}, "~standard", { enumerable: true, get: read })), jsonSchema)
    : new Proxy(jsonSchema, {
        get(target, key, receiver) {
          if (key === "~standard") return read()
          return Reflect.get(target, key, receiver)
        },
      })

  expect(withAgentToolJsonSchema(schema as never)).toBe(schema)
  expect(agentToolJsonSchema(schema as never, "input")).toEqual(jsonSchema)
  expect(inspectAgentTools({ send_message: { inputSchema: schema } })?.[0]?.inputSchema).toEqual(jsonSchema)
  expect(read).not.toHaveBeenCalled()
})

it("unwraps the AI SDK jsonSchema() wrapper that MCP client tools use", () => {
  const input: JSONSchema7 = { properties: { expand: { type: "string" }, id: { type: "string" } }, required: ["id"], type: "object" }
  const schema = jsonSchema(input)

  expect(agentToolJsonSchema(schema as never, "input")).toEqual(input)
  expect(inspectAgentTools({ threads_get: { inputSchema: schema as never } })?.[0]?.inputSchema).toEqual(input)
})

it("reuses cached Valibot schema wrappers while isolating caller mutations", () => {
  const schema = v.object({
    filter: v.object({ tag: v.string() }),
    message: v.pipe(v.string(), v.minLength(1)),
  })
  const firstWrapper = withAgentToolJsonSchema(schema)
  const secondWrapper = withAgentToolJsonSchema(schema)
  expect(secondWrapper).toBe(firstWrapper)
  expect(Reflect.set(firstWrapper, "~standard", undefined)).toBe(false)
  expect(Object.isFrozen(firstWrapper["~standard"])).toBe(true)
  expect(Object.isFrozen((firstWrapper["~standard"] as { jsonSchema?: unknown }).jsonSchema)).toBe(true)

  const first = agentToolJsonSchema(schema, "input") as { properties: Record<string, Record<string, unknown>>, required: string[] }
  first.properties.injected = { type: "number" }
  first.properties.filter.properties = { polluted: { type: "boolean" } }
  first.required.push("injected")

  const second = agentToolJsonSchema(schema, "input") as { properties: Record<string, Record<string, unknown>>, required: string[] }
  expect(second).not.toBe(first)
  expect(second.properties.injected).toBeUndefined()
  expect(second.properties.filter.properties).toEqual({ tag: { type: "string" } })
  expect(second.required).toEqual(["filter", "message"])

  const alreadyWrapped = { send: { inputSchema: firstWrapper, name: "send" } }
  expect(withAgentToolJsonSchemas(alreadyWrapped)).toBe(alreadyWrapped)
  const zodTools = { check: { inputSchema: z.object({ id: z.string() }), name: "check" } }
  expect(withAgentToolJsonSchemas(zodTools)).toBe(zodTools)
})

it("reuses cached Valibot output schemas independently from input schemas", () => {
  const schema = v.pipe(v.string(), v.transform(value => value.length))
  const input = agentToolJsonSchema(schema, "input") as Record<string, unknown>
  const output = agentToolJsonSchema(schema, "output") as Record<string, unknown>
  input.mutated = true

  expect(agentToolJsonSchema(schema, "input")).not.toHaveProperty("mutated")
  expect(agentToolJsonSchema(schema, "output")).toEqual(output)
  expect(agentToolJsonSchema(schema, "output")).not.toBe(output)
})

it("bypasses the default Valibot schema cache when libraryOptions are provided", () => {
  const schema = v.object({ message: v.string() })
  const wrapped = withAgentToolJsonSchema(schema) as unknown as {
    "~standard": { jsonSchema: { input: (options: { libraryOptions?: Record<string, unknown>, target: string }) => Record<string, unknown> } }
  }
  const defaultSchema = wrapped["~standard"].jsonSchema.input({ target: "draft-07" })
  const customSchema = wrapped["~standard"].jsonSchema.input({ libraryOptions: { custom: true }, target: "draft-07" })

  expect(customSchema).toEqual(defaultSchema)
  expect(customSchema).not.toBe(defaultSchema)
})

it("preserves an own __proto__ tool when preparing schemas", () => {
  const tools = { ["__proto__"]: { inputSchema: v.string(), name: "__proto__" } }
  const normalized = withAgentToolJsonSchemas(tools)
  const prepared = prepareAgentTools(tools, { normalizeSchema: withAgentToolJsonSchema })
  expect(Object.keys(normalized)).toEqual(["__proto__"])
  expect(Object.keys(prepared)).toEqual(["__proto__"])
})
