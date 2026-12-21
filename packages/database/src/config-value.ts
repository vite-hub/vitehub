import type { DatabaseConfigValue, RuntimeEnvDeclarationLike } from "./types.ts"

export function createRuntimeEnvConfigValue(names: string[], defaultValue?: string): RuntimeEnvDeclarationLike {
  return {
    kind: "env-variable",
    source: {
      kind: "env",
      name: names[0]!,
      ...(names.length > 1 ? { names } : {}),
    },
    ...(typeof defaultValue !== "undefined" ? { default: defaultValue } : {}),
  }
}

export function supabaseDatabaseUrl() {
  return createRuntimeEnvConfigValue(["SUPABASE_DB_URL"])
}

export function withConfigValueFallback(value: DatabaseConfigValue | undefined, fallback: string | undefined): DatabaseConfigValue | undefined {
  if (fallback === undefined) return value
  if (value === undefined) return fallback
  if (typeof value === "string") return value
  return { ...value, default: value.default ?? fallback }
}

function getRuntimeEnvNames(value: RuntimeEnvDeclarationLike) {
  return value.source?.names ?? (value.source?.name ? [value.source.name] : [])
}

export function unsetConfigValueEnvNames(value: DatabaseConfigValue | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
  if (typeof value !== "object") return []
  const names = getRuntimeEnvNames(value)
  return names.some(name => env[name]) ? [] : names
}

export function isUnsetRuntimeEnvValue(value: DatabaseConfigValue | undefined, env: NodeJS.ProcessEnv = process.env) {
  if (typeof value !== "object") return false
  const names = getRuntimeEnvNames(value)
  return names.length > 0 && names.every(name => !env[name])
}

export function renderConfigValueExpression(value: DatabaseConfigValue | undefined) {
  if (typeof value === "undefined") return
  if (typeof value === "string") return JSON.stringify(value)
  const expressions = getRuntimeEnvNames(value).map(name => `process.env[${JSON.stringify(name)}]`)
  if (typeof value?.default === "string") expressions.push(JSON.stringify(value.default))
  return expressions.length ? expressions.join(" || ") : undefined
}

export function resolveConfigValue(value: DatabaseConfigValue | undefined, env: NodeJS.ProcessEnv = process.env) {
  if (typeof value === "string" || typeof value === "undefined") return value
  for (const name of getRuntimeEnvNames(value)) {
    const resolved = env[name]
    if (typeof resolved === "string" && resolved.length > 0) return resolved
  }
  return typeof value.default === "string" ? value.default : undefined
}
