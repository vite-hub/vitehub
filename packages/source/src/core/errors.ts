import { getViteHubErrorShape, toResultError, ViteHubError } from "@vite-hub/runtime"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { Diagnostic } from "nostics"

import type { ResultError } from "@vite-hub/runtime"
import type { SourceCapabilities } from "../capabilities.ts"

export type SourceErrorCode = "SOURCE_FAILED" | "SOURCE_NOT_FOUND" | "SOURCE_OPERATION_UNSUPPORTED" | "SOURCE_PATH_INVALID"

export function sourceError(message: string, options?: ErrorOptions): ViteHubError {
  return new ViteHubError("SOURCE_FAILED", message, options)
}

export function sourceNotFoundError(name: string): ViteHubError {
  return new ViteHubError("SOURCE_NOT_FOUND", `[vitehub] Source "${name}" is not registered. Create server/sources/${name}.ts with the Source as its default export.`, {
    details: { name },
  })
}

export function sourcePathError(path: string): ViteHubError {
  const publicPath = path.slice(0, 4_096)
  return new ViteHubError("SOURCE_PATH_INVALID", `[vitehub] Source path escapes the source root: ${JSON.stringify(publicPath)}.`, {
    details: { path: publicPath },
  })
}

export function isSourceError(value: unknown): boolean {
  const code = getViteHubErrorShape(value)?.code
  return code === "SOURCE_FAILED" || code === "SOURCE_NOT_FOUND" || code === "SOURCE_OPERATION_UNSUPPORTED" || code === "SOURCE_PATH_INVALID"
}

const fixes: Record<Exclude<SourceErrorCode, "SOURCE_OPERATION_UNSUPPORTED">, string> = {
  SOURCE_FAILED: "Read `error.cause` for the error of the Source loader, such as a network or file error.",
  SOURCE_NOT_FOUND: "Create `server/sources/<name>.ts` with the Source as its default export, or pass the Source value to `useSource()`.",
  SOURCE_PATH_INVALID: "Pass a key inside the Source root, without `..` segments.",
}

/** The `[error, data]` error of a reader operation that failed. */
export function sourceResultError(error: unknown): ResultError<SourceErrorCode> {
  const shape = getViteHubErrorShape(error)
  const code = shape?.code === "SOURCE_NOT_FOUND" || shape?.code === "SOURCE_PATH_INVALID" ? shape.code : "SOURCE_FAILED"
  return toResultError(new Diagnostic<SourceErrorData, SourceErrorCode>({
    cause: error,
    code,
    data: { ...shape?.details },
    docs: "https://vitehub.dev/docs/source/server-api#errors",
    fix: fixes[code],
    why: shape?.message ?? "The Source loader failed. `error.cause` holds its error.",
  }))
}

/** The data of a reader error: the details of the error, such as the `path` of `SOURCE_PATH_INVALID`. */
export type SourceErrorData = Readonly<Record<string, unknown>>

export function sourceUnsupported(capabilities: SourceCapabilities, operation: keyof SourceCapabilities & string, reason?: string): ResultError<"SOURCE_OPERATION_UNSUPPORTED"> {
  return unsupportedOperation("SOURCE", capabilities, operation, reason)
}
