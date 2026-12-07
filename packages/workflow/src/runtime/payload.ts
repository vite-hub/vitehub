import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import type { StandardSchemaV1 } from "../types.ts"

interface PayloadSchema<T> {
  safeParse: (payload: unknown) => { success: boolean, data?: T, error?: unknown }
}

interface ParsePayloadSchema<T> {
  parse: (payload: unknown) => T
}

type PayloadValidator<T> =
  | PayloadSchema<T>
  | ParsePayloadSchema<T>
  | ((payload: unknown) => T | Promise<T>)

/** Reads a JSON body as parsed JSON and any other body as text. The value is not checked: pass it to `validatePayload()`. */
export async function readRequestPayload(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
  const text = await request.text()
  if (contentType !== "application/json") return text
  try {
    return JSON.parse(text)
  }
  catch (cause) {
    throw workflowErrorDiagnostics.WORKFLOW_PAYLOAD_JSON_INVALID({ cause })
  }
}

export async function validatePayload<T>(payload: unknown, schema: PayloadValidator<T>): Promise<T> {
  if (typeof schema === "function") {
    return await schema(payload)
  }

  if (hasSchemaMethod(schema, "safeParse") && typeof (schema as { safeParse?: unknown }).safeParse === "function") {
    // SAFETY: The guard verifies an allowed callable method; PayloadValidator<T> owns its result contract.
    const result = (schema as PayloadSchema<T>).safeParse(payload)
    if (!result.success) {
      throw result.error || workflowErrorDiagnostics.WORKFLOW_R0021({ message: "Invalid workflow payload." })
    }
    return result.data as T
  }

  if (hasSchemaMethod(schema, "parse") && typeof (schema as { parse?: unknown }).parse === "function") {
    // SAFETY: The guard verifies an allowed callable method; PayloadValidator<T> owns its result contract.
    return (schema as ParsePayloadSchema<T>).parse(payload)
  }

  throw workflowErrorDiagnostics.WORKFLOW_R0022({ message: "Invalid workflow payload schema." })
}

function hasSchemaMethod<T>(value: PayloadSchema<T> | ParsePayloadSchema<T>, key: "parse" | "safeParse"): boolean {
  if (Object.hasOwn(value, key)) return true
  let prototype = Object.getPrototypeOf(value)
  while (prototype !== null) {
    if (Object.hasOwn(prototype, key)) {
      const constructor = Object.hasOwn(prototype, "constructor") ? prototype.constructor : undefined
      return typeof constructor === "function"
        && constructor.prototype === prototype
        && Function.prototype.toString.call(constructor) !== Function.prototype.toString.call(Object)
    }
    prototype = Object.getPrototypeOf(prototype)
  }
  return false
}

export async function readValidatedPayload<T>(request: Request, schema: PayloadValidator<T>): Promise<T> {
  return await validatePayload<T>(await readRequestPayload(request), schema)
}

function issuePath(path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined): string {
  return (path ?? []).map(segment => String(typeof segment === "object" ? segment.key : segment)).join(".")
}

/**
 * Checks `payload` with the Standard Schema of a Workflow and returns the schema output, such as a `Date` from a
 * string. Throws `WORKFLOW_PAYLOAD_INVALID` with each issue and its path.
 */
export async function validateWorkflowPayload<TPayload>(name: string, schema: StandardSchemaV1<unknown, TPayload> | undefined, payload: unknown): Promise<TPayload> {
  // SAFETY: Without a schema, the Workflow takes the payload of `start()` as it is.
  if (!schema) return payload as TPayload
  const result = await schema["~standard"].validate(payload)
  if (!result.issues) return result.value
  const paths = result.issues.map(issue => ({ message: issue.message, path: issuePath(issue.path) }))
  const issues = paths.map(({ message, path }) => path ? `${path}: ${message}` : message).join("; ")
  throw workflowErrorDiagnostics.WORKFLOW_PAYLOAD_INVALID({ issues, name, paths })
}
