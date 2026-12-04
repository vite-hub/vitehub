import type { ConsoleRequestEvent } from "../src/console/runtime/server/request.ts"

export interface ConsoleTestEvent {
  body?: unknown
  context?: { params?: Record<string, string | undefined> }
  env?: Record<string, unknown>
  headers?: ConstructorParameters<typeof Headers>[0]
  method?: string
  remoteAddress?: string
  res?: { headers?: Headers, status?: number }
  url: string
  waitUntil?: (promise: Promise<unknown>) => void
}

export function consoleEvent(input: ConsoleTestEvent): ConsoleRequestEvent {
  const method = input.method ?? (input.body === undefined ? "GET" : "POST")
  const body = input.body === undefined ? undefined : typeof input.body === "string" ? input.body : JSON.stringify(input.body)
  const headers = new Headers(input.headers)
  if (body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json")
  return {
    ...(input.context ? { context: input.context } : {}),
    "~standard": {
      vendor: "test",
      req: new Request(new URL(input.url, "http://localhost"), { body, headers, method }),
      res: input.res ?? { headers: new Headers() },
      runtime: {
        ...(input.env ? { cloudflare: { env: input.env } } : {}),
        ...(input.remoteAddress ? { clientAddress: input.remoteAddress } : {}),
      },
      ...(input.waitUntil ? { waitUntil: input.waitUntil } : {}),
    },
  }
}

export function requestEvent(request: Request, extra: { context?: { params?: Record<string, string | undefined> }, remoteAddress?: string } = {}): ConsoleRequestEvent {
  const { remoteAddress, ...rest } = extra
  return { ...rest, "~standard": { vendor: "test", req: request, res: { headers: new Headers() }, ...(remoteAddress ? { runtime: { clientAddress: remoteAddress } } : {}) } }
}

export function routeRequest(event: ConsoleRequestEvent): Request {
  const standard = event["~standard"]
  if (!("~standard" in standard.req)) Object.defineProperty(standard.req, "~standard", { configurable: true, value: standard })
  return standard.req
}
