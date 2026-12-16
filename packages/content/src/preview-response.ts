/**
 * Whether a frame form may run. The same-origin rule keeps another site from rendering a document of its choosing on
 * this origin with a leaked token. The one other origin that posts legitimately is the Console that the app is linked
 * to, so the app can trust it: an exact match of `Origin` runs the form, whatever `Sec-Fetch-Site` says, and `origin`
 * is the one to allow to frame the answer. The frame token check stays for every origin.
 */
export function frameSource(request: { origin?: string, site?: string }, pageOrigin: string, trusted: () => readonly string[]): { blocked: boolean, origin?: string } {
  const { origin, site } = request
  if (origin !== undefined && origin !== pageOrigin && origin !== "null" && trusted().includes(origin)) return { blocked: false, origin }
  if (site !== undefined && site !== "same-origin") return { blocked: true }
  return { blocked: origin !== undefined && origin !== "null" && origin !== pageOrigin }
}

/**
 * The `Content-Security-Policy` value to add so `origin` can frame an answer, or undefined when the page sets its own
 * `frame-ancestors` or `X-Frame-Options`. Browsers ignore `X-Frame-Options` when a policy has `frame-ancestors`, so
 * adding one would lift it. A policy of the page stays as the page set it.
 */
export function frameAncestorsPolicy(headers: Headers, origin: string): string | undefined {
  if (headers.has("x-frame-options")) return
  const existing = headers.get("content-security-policy")
  if (existing !== null && /(?:^|[;,])\s*frame-ancestors[\s;]/i.test(`${existing};`)) return
  return `frame-ancestors 'self' ${origin}`
}

export const privateHeaders: ReadonlyArray<readonly [string, string]> = [
  ["cache-control", "private, no-store"],
  ["x-robots-tag", "noindex, nofollow"],
]

function isObjectOrFunction(value: unknown): value is Record<string, unknown> {
  return value !== null && Object(value) === value
}

export function isResponseLike(value: unknown): value is Response {
  if (!isObjectOrFunction(value) || !isObjectOrFunction(value.headers)) return false
  const headers = value.headers
  return headers.set instanceof Function && typeof value.status === "number" && "body" in value
}

function editHeaders<TResult>(result: TResult, edit: (headers: Headers) => void): TResult {
  if (!isResponseLike(result)) return result
  try {
    edit(result.headers)
    return result
  }
  catch {
    const copy = new Response(result.body, result)
    edit(copy.headers)
    // SAFETY: The copy is a Response, the same type as the result it replaces.
    return copy as TResult
  }
}

export function privateResponse<TResult>(result: TResult): TResult {
  return editHeaders(result, (headers) => {
    for (const [name, value] of privateHeaders) headers.set(name, value)
  })
}

export function allowFrameAncestor<TResult>(result: TResult, origin: string): TResult {
  return editHeaders(result, (headers) => {
    const policy = frameAncestorsPolicy(headers, origin)
    if (policy) headers.append("content-security-policy", policy)
  })
}

