type HostedCommentsModule = typeof import("./server/hosted-comments.ts")

let resolvedModule: HostedCommentsModule | undefined
let loaded: Promise<HostedCommentsModule> | undefined

function loadHostedComments(): Promise<HostedCommentsModule> {
  if (loaded) return loaded
  loaded = import("./server/hosted-comments.ts").then(
    (module) => {
      resolvedModule = module
      return module
    },
    (error) => {
      loaded = undefined
      throw error
    },
  )
  return loaded
}

function acceptsHtml(request: Request): boolean {
  const accept = request.headers.get("accept")
  if (!accept || !accept.toLowerCase().includes("text/html")) return false
  return accept.split(",").some((range) => {
    const [type, ...parameters] = range.split(";").map(part => part.trim())
    if (type?.toLowerCase() !== "text/html") return false
    const quality = parameters.find(part => /^q\s*=/i.test(part))?.split("=")[1]?.trim()
    return quality === undefined || (Number(quality) > 0 && Number(quality) <= 1)
  })
}

function isConditionalHtmlRequest(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false
  if (!request.headers.has("if-none-match") && !request.headers.has("if-modified-since")) return false
  return acceptsHtml(request)
}

function isRequestLike(value: unknown): value is Request {
  if (value === null || typeof value !== "object") return false
  const headers: unknown = Reflect.get(value, "headers")
  return typeof Reflect.get(value, "url") === "string"
    && typeof Reflect.get(value, "method") === "string"
    && headers !== null
    && typeof headers === "object"
    && typeof Reflect.get(headers, "get") === "function"
    && typeof Reflect.get(headers, "has") === "function"
}

function isHtmlSuccessResponse(response: Response): boolean {
  return response.status === 200 && (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")
}

/**
 * The Nitro plugin of the Hosted Comments pill, in an app that the ViteHub Console links and that has no app Comments.
 * It adds the loader to the HTML pages of the app. See `server/hosted-comments.ts`.
 */
export default function viteHubConsoleHostedComments(nitroApp: unknown): void {
  if (nitroApp === null || typeof nitroApp !== "object") return
  const h3: unknown = Reflect.get(nitroApp, "h3")
  const perRequestFetchOwner: object = h3 !== null && typeof h3 === "object" && Reflect.get(h3, "fetch") instanceof Function ? h3 : nitroApp
  const fetch: unknown = Reflect.get(perRequestFetchOwner, "fetch")
  if (!(fetch instanceof Function)) return
  Reflect.set(perRequestFetchOwner, "fetch", async (request: unknown, ...rest: unknown[]) => {
    if (isRequestLike(request) && isConditionalHtmlRequest(request)) {
      const module = resolvedModule ?? await loadHostedComments()
      const prepared = module.prepareHostedCommentsRequest(request)
      if (!prepared) return Reflect.apply(fetch, perRequestFetchOwner, [request, ...rest])
      let response: unknown
      try {
        response = await Reflect.apply(fetch, perRequestFetchOwner, [prepared.request, ...rest])
      }
      finally {
        prepared.restore()
      }
      if (!(response instanceof Response) || !isHtmlSuccessResponse(response)) return response
      return module.applyHostedComments(prepared.request, response, prepared.config, prepared.ifNoneMatch)
    }
    const response: unknown = await Reflect.apply(fetch, perRequestFetchOwner, [request, ...rest])
    if (!(response instanceof Response) || !isRequestLike(request) || !isHtmlSuccessResponse(response)) return response
    const module = resolvedModule ?? await loadHostedComments()
    return module.withHostedComments(request, response)
  })
}
