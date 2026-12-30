/*
 * Lazy diagnostics registries for `@vite-hub/agent`.
 *
 * Defers per-code handle closure and docs URL construction until a diagnostic code is first accessed, and merges
 * sub-registries without eagerly spreading every code at module load time. Preserves `nostics` `Diagnostic`
 * instances, `registry.is()`, `handle.is()`, `in`, `Object.keys()`, `Object.entries()`, and object spread semantics.
 *
 * Does not define diagnostic codes or alter catalog discovery.
 */
import { Diagnostic } from "nostics"

import type {
  AnyDiagnosticReporter,
  DefineDiagnosticsOptions,
  DiagnosticDefinition,
  Diagnostics,
} from "nostics"

type DiagnosticCodes = Record<string, DiagnosticDefinition> & { is?: never }

type Guarded<TGuard> = TGuard extends (error: unknown) => error is infer TError ? TError : never
type UnionToIntersection<U> = (U extends unknown ? (value: U) => void : never) extends (value: infer I) => void ? I : never
type DiagnosticRegistry = { is: (error: unknown) => boolean }

export type MergedDiagnostics<TRegistries extends readonly DiagnosticRegistry[]> =
  Omit<UnionToIntersection<TRegistries[number]>, "is"> & {
    is: (error: unknown) => error is Guarded<TRegistries[number]["is"]>
  }

const codeCheckers = new WeakMap<object, (code: string) => boolean>()

function resolveField<T>(value: T | ((params: never) => T) | undefined, params: Record<string, unknown>): T | undefined {
  if (typeof value !== "function") return value
  // SAFETY: Diagnostic definitions declare field resolvers that accept the call-site params object.
  return (value as (input: Record<string, unknown>) => T)(params)
}

function deriveDocs(docsBase: string | ((code: string) => string | undefined) | undefined, code: string): string | undefined {
  return typeof docsBase === "string" ? `${docsBase}/${code.toLowerCase()}` : docsBase?.(code)
}

/**
 * Creates a lazy `nostics`-compatible diagnostics registry. Each handle is created and cached on first access.
 */
/* @__NO_SIDE_EFFECTS__ */
export function defineDiagnostics<
  const Codes extends DiagnosticCodes,
  const Reporters extends readonly AnyDiagnosticReporter[] = readonly [],
>(options: DefineDiagnosticsOptions<Codes, Reporters>): Diagnostics<Codes, Reporters> {
  const { codes, docsBase, reporters = [] } = options
  const id = Symbol()
  const is = (error: unknown): error is Diagnostic<unknown, string> => error instanceof Diagnostic && id in error
  const target = Object.defineProperty({}, "is", { value: is })
  const cache = new Map<string, unknown>()
  // SAFETY: Code map keys are strings matching the docsBase callback contract.
  const docsResolver = docsBase as string | ((code: string) => string | undefined) | undefined

  const resolveHandle = (code: string): unknown => {
    const existing = cache.get(code)
    if (existing !== undefined) return existing
    const definition: DiagnosticDefinition | undefined = Object.hasOwn(codes, code) ? codes[code] : undefined
    if (!definition) return undefined
    const docs = definition.docs === false ? undefined : definition.docs || deriveDocs(docsResolver, code)
    const handle = (params: Record<string, unknown> = {}, reporterOptions: unknown = {}) => {
      const diagnostic = new Diagnostic(
        {
          code,
          why: resolveField(definition.why, params) ?? "",
          fix: resolveField(definition.fix, params),
          docs,
          cause: params.cause,
          // SAFETY: Call-site `sources` follows DiagnosticCallParams when provided.
          sources: params.sources as string[] | undefined,
          data: resolveField(definition.data, params),
        },
        handle,
      )
      Reflect.set(diagnostic, id, 1)
      for (const reporter of reporters) reporter(diagnostic, reporterOptions)
      return diagnostic
    }
    handle.is = (error: unknown) => is(error) && error.code === code
    cache.set(code, handle)
    return handle
  }

  const proxy = new Proxy(target, {
    get(base, prop, receiver) {
      if (prop === "is") return is
      if (typeof prop === "string" && Object.hasOwn(codes, prop)) return resolveHandle(prop)
      return Reflect.get(base, prop, receiver)
    },
    getOwnPropertyDescriptor(base, prop) {
      if (prop === "is") return Object.getOwnPropertyDescriptor(base, "is")
      if (typeof prop === "string" && Object.hasOwn(codes, prop)) {
        return { configurable: true, enumerable: true, value: resolveHandle(prop), writable: true }
      }
      return undefined
    },
    has(base, prop) {
      if (prop === "is") return true
      if (typeof prop === "string" && Object.hasOwn(codes, prop)) return true
      return Reflect.has(base, prop)
    },
    ownKeys() {
      return ["is", ...Object.keys(codes)]
    },
  })
  codeCheckers.set(proxy, code => Object.hasOwn(codes, code))
  // SAFETY: The Proxy exposes a DiagnosticHandle for every code in `codes` and the non-enumerable `is` guard.
  return proxy as Diagnostics<Codes, Reporters>
}

/**
 * Merges multiple diagnostics registries lazily without spreading or instantiating their handles at module load time.
 */
/* @__NO_SIDE_EFFECTS__ */
export function mergeDiagnostics<const TRegistries extends readonly DiagnosticRegistry[]>(...registries: TRegistries): MergedDiagnostics<TRegistries> {
  const is = (error: unknown) => registries.some(registry => registry.is(error))
  const target = Object.defineProperty({}, "is", { value: is })
  const ownerOf = (prop: string): DiagnosticRegistry | undefined => {
    for (let index = registries.length - 1; index >= 0; index--) {
      const registry = registries[index]!
      const check = codeCheckers.get(registry)
      if (check ? check(prop) : Object.hasOwn(registry, prop)) return registry
    }
  }
  const proxy = new Proxy(target, {
    get(base, prop, receiver) {
      if (prop === "is") return is
      if (typeof prop === "string") {
        const owner = ownerOf(prop)
        if (owner) return Reflect.get(owner, prop, owner)
      }
      return Reflect.get(base, prop, receiver)
    },
    getOwnPropertyDescriptor(base, prop) {
      if (prop === "is") return Object.getOwnPropertyDescriptor(base, "is")
      if (typeof prop === "string") {
        const owner = ownerOf(prop)
        if (owner) return Object.getOwnPropertyDescriptor(owner, prop)
      }
      return undefined
    },
    has(base, prop) {
      if (prop === "is") return true
      if (typeof prop === "string" && ownerOf(prop)) return true
      return Reflect.has(base, prop)
    },
    ownKeys() {
      const keys = new Set<string | symbol>(["is"])
      for (const registry of registries) {
        for (const key of Reflect.ownKeys(registry)) {
          if (key !== "is") keys.add(key)
        }
      }
      return [...keys]
    },
  })
  codeCheckers.set(proxy, prop => ownerOf(prop) !== undefined)
  // SAFETY: The Proxy forwards every diagnostic handle from `registries` and exposes the combined `is` guard.
  return proxy as MergedDiagnostics<TRegistries>
}
