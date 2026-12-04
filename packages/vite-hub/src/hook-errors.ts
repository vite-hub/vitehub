import { inspect } from "node:util"

import { createConsoleReporter } from "nostics"

import type { Diagnostic } from "nostics"

import type { Plugin, PluginOption } from "vite"

const inspectedByVite = new Set(["config", "configResolved"])
const printed = new WeakSet<object>()

function isDiagnostic(error: unknown): error is Diagnostic {
  return error instanceof Error
    && typeof Reflect.get(error, "code") === "string"
    && (typeof Reflect.get(error, "fix") === "string" || typeof Reflect.get(error, "docs") === "string")
}

function formatViteHubDiagnostic(diagnostic: Diagnostic<unknown>, cause?: string): string {
  const details = [
    ...(diagnostic.sources?.length ? [`sources: ${diagnostic.sources.join(", ")}`] : []),
    ...(cause ? [`cause: ${cause}`] : []),
    ...(diagnostic.docs ? [`see: ${diagnostic.docs}`] : []),
    ...(diagnostic.fix ? [`fix: ${diagnostic.fix}`] : []),
  ]
  return [`[${diagnostic.name}] ${diagnostic.message}`, ...details.map((detail, index) => `${index < details.length - 1 ? "├▶" : "╰▶"} ${detail}`)].join("\n")
}

const printDiagnostic = createConsoleReporter({ method: "error", formatter: formatViteHubDiagnostic })

/**
 * Makes `util.inspect` show a diagnostic as its short text, with the fix on the last line. Vite prints an error of the
 * config file, such as one that `vitehub()` throws, and of a `config` or `configResolved` hook with `util.inspect`.
 * Without this, the terminal shows the stack and then every field, and the fix is in the middle of that dump.
 * The error keeps its message, stack and fields.
 */
export function withShortInspect(error: unknown): unknown {
  if (isDiagnostic(error) && !Object.hasOwn(error, inspect.custom)) {
    const cause = error.cause === undefined ? undefined : error.cause instanceof Error ? error.cause.message : String(error.cause)
    Object.defineProperty(error, inspect.custom, { value: () => formatViteHubDiagnostic(error, cause) })
  }
  return error
}

function throwShort(error: unknown): never {
  throw withShortInspect(error)
}

function report(error: unknown): never {
  if (isDiagnostic(error) && !printed.has(error)) {
    printed.add(error)
    printDiagnostic(error, {})
  }
  throw error
}

function wrap<T extends (...args: never[]) => unknown>(handler: T, onError: (error: unknown) => never): T {
  return function (this: unknown, ...args: Parameters<T>) {
    let result: unknown
    try {
      result = handler.apply(this, args)
    }
    catch (error) {
      onError(error)
    }
    return result instanceof Promise ? result.catch(onError) : result
  } as T
}

function wrapPlugin(plugin: Plugin): void {
  for (const [name, hook] of Object.entries(plugin)) {
    const onError = inspectedByVite.has(name) ? throwShort : report
    if (typeof hook === "function") Reflect.set(plugin, name, wrap(hook, onError))
    else if (hook && typeof hook === "object" && "handler" in hook && typeof hook.handler === "function") hook.handler = wrap(hook.handler, onError)
  }
}

/**
 * Makes the build and dev hooks of the ViteHub plugins print the fix and docs link of a ViteHub error before Vite or
 * Rolldown reports it, and makes Vite print an error of a `config` or `configResolved` hook short. The error itself does
 * not change. The plugins keep their identity, so other plugins still find them.
 */
export function withPrintedDiagnostics<T extends PluginOption>(option: T): T {
  if (option instanceof Promise) {
    option.then(withPrintedDiagnostics, () => {})
    return option
  }
  if (Array.isArray(option)) {
    for (const item of option) withPrintedDiagnostics(item)
    return option
  }
  if (option && typeof option === "object" && "name" in option) wrapPlugin(option)
  return option
}
