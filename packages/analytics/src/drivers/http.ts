import { analyticsErrors } from "../errors.ts"

export interface HttpProvider {
  /** The name in errors, such as `PostHog`. */
  label: string
  fetch: typeof fetch
}

const timeoutMs = 30_000

/** The browser of an event that no browser caused. Umami and Plausible drop events without a browser. */
export const serverUserAgent = "Mozilla/5.0 (compatible; ViteHub)"

/** An error for an answer that the platform gave with an ok status. */
export function refused(provider: HttpProvider, reason: string) {
  return analyticsErrors.ANALYTICS_OPERATION_FAILED({ action: "finish the request", driver: provider.label, reason })
}

/** Requests a hosted platform. Throws for a status that is not ok. */
export async function request(provider: HttpProvider, url: string, init: RequestInit): Promise<Response> {
  const response = await provider.fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw refused(provider, `HTTP ${response.status} ${(await response.text()).slice(0, 300)}`)
  return response
}

/** Posts JSON to a hosted platform. */
export function postJson(provider: HttpProvider, url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return request(provider, url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
}

/** The rows under `key` of a JSON answer, or of the answer itself. */
export async function rowsOf(response: Response, key?: string): Promise<unknown[]> {
  const body: unknown = await response.json()
  const rows: unknown = key === undefined ? body : Reflect.get(Object(body), key)
  return Array.isArray(rows) ? rows : []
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

/** An error for a read that the platform has no answer for. */
export function unsupported(driver: string, operation: string) {
  return analyticsErrors.ANALYTICS_OPERATION_UNSUPPORTED({ driver, operation })
}
