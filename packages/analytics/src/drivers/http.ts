import { analyticsErrors } from "../errors.ts"

export interface HttpProvider {
  /** The name in errors, such as `PostHog`. */
  label: string
  fetch: typeof fetch
}

const timeoutMs = 30_000

/** Posts JSON to a hosted platform and reads the JSON of the answer. Throws for a status that is not ok. */
export async function requestJson(provider: HttpProvider, url: string, body: unknown, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await provider.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  if (!response.ok) {
    throw analyticsErrors.ANALYTICS_OPERATION_FAILED({ action: "finish the request", driver: provider.label, reason: `HTTP ${response.status} ${text.slice(0, 300)}` })
  }
  return text ? JSON.parse(text) as unknown : undefined
}

/** The text of a server variable, or `undefined` when it is empty. */
export function optionalEnv(env: Readonly<Record<string, unknown>>, name: string): string | undefined {
  const value = env[name]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

/** The text of a server variable that the driver cannot work without. */
export function requiredEnv(env: Readonly<Record<string, unknown>>, driver: string, name: string): string {
  const value = optionalEnv(env, name)
  if (!value) throw analyticsErrors.ANALYTICS_ENV_MISSING({ driver, name })
  return value
}
