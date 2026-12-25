import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"

export const modes = ["node-build", "node-dev", "cloudflare-build", "cloudflare-dev"] as const
export type Mode = (typeof modes)[number]
export type Target = "node" | "cloudflare"

export function nitroWorkerUnavailable(mode: Mode, response: Response): boolean {
  return mode.endsWith("-dev") && response.status === 503 && response.headers.get("refresh") === "3"
}

async function nitroRebuildDroppedRequest(mode: Mode, response: Response): Promise<boolean> {
  if (!mode.endsWith("-dev") || response.status !== 500) return false
  return (await response.clone().text()).includes('"socket hang up"')
}

export interface ProbeContext {
  appDir: string
  mode: Mode
  origin: string
  target: Target
  fetch: (path: string, init?: RequestInit) => Promise<Response>
}

export function withNitroReadiness(mode: Mode, fetch: ProbeContext["fetch"], { replaySafe = false } = {}): ProbeContext["fetch"] {
  if (!mode.endsWith("-dev")) return fetch
  return async (path, init) => {
    const method = init?.method?.toUpperCase() ?? "GET"
    if (!replaySafe && method !== "GET" && method !== "HEAD") return fetch(path, init)
    return retryUnavailableNitroWorker(mode, () => fetch(path, init))
  }
}

export async function retryUnavailableNitroWorker(mode: Mode, request: () => Promise<Response>): Promise<Response> {
  let retryDeadline: number | undefined
  for (;;) {
    const response = await request()
    retryDeadline ??= Date.now() + 30_000
    if (Date.now() >= retryDeadline) return response
    if (!nitroWorkerUnavailable(mode, response) && !await nitroRebuildDroppedRequest(mode, response)) return response
    await response.body?.cancel()
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

export async function probeOneNitroWorker(readWorker: () => Promise<string | undefined>, probe: () => Promise<void>) {
  const worker = await readWorker()
  try {
    await probe()
  }
  catch (error) {
    const deadline = Date.now() + 30_000
    let next = await readWorker()
    while (!next && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 500))
      next = await readWorker()
    }
    if (!next || next === worker) throw error
    await probe()
  }
}

export interface PrepareContext {
  mode: Mode
  appDir: string
  origin: string
  vitehub: (args: string[]) => Promise<void>
  wrangler: (args: string[]) => Promise<void>
}

export class ConfigSource {
  constructor(readonly source: string, readonly imports: readonly string[]) {}
}

export function envDeclaration(source: string) {
  return new ConfigSource(source, [`import { env } from "vite-hub/env"`])
}

export interface PrimitiveRow {
  id: string
  packages: readonly `@vite-hub/${string}`[]
  dependencies?: Readonly<Record<string, string>>
  vitehub?: (target: Target, origin: string) => Record<string, unknown>
  files: Readonly<Record<string, string>>
  prepare?: (context: PrepareContext) => Promise<void>
  probe: (context: ProbeContext) => Promise<void>
  workerLocal?: true
  exempt?: Partial<Record<Mode, string>>
}

export async function setServerEnv({ appDir, mode }: Pick<PrepareContext, "appDir" | "mode">, values: Record<string, string>) {
  Object.assign(process.env, values)
  if (mode !== "cloudflare-build") return
  const file = join(appDir, ".output/server/.dev.vars")
  const current = await readFile(file, "utf8").catch(() => "")
  await writeFile(file, `${current}${Object.entries(values).map(([name, value]) => `${name}=${JSON.stringify(value)}\n`).join("")}`)
}

export async function expectJson(response: Response, expected: unknown) {
  const body = await response.text()
  if (!response.ok) throw new Error(`${response.url} answered ${response.status}: ${body.slice(0, 2000)}`)
  const value: unknown = JSON.parse(body)
  if (!isDeepStrictEqual(value, expected)) {
    throw new Error(`${response.url} answered ${body}, expected ${JSON.stringify(expected)}`)
  }
}
