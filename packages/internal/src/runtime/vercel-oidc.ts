/**
 * The OIDC token in the file that `VERCEL_OIDC_TOKEN_FILE` names, or `undefined` when the variable is unset. Vercel
 * sets the variable in a Daemon, which has no request with an `x-vercel-oidc-token` header and no
 * `VERCEL_OIDC_TOKEN`. Vercel writes a new token to the file before the old one expires, so read it for each call.
 */
export async function readVercelOidcTokenFile(env: Record<string, string | undefined> = globalThis.process?.env ?? {}): Promise<string | undefined> {
  const file = env.VERCEL_OIDC_TOKEN_FILE
  if (!file) return undefined
  const { readFile } = await import("node:fs/promises")
  return (await readFile(file, "utf8")).trim() || undefined
}

/**
 * The OIDC token that Vercel gives running code: the `x-vercel-oidc-token` header of the active request, then the file
 * that `VERCEL_OIDC_TOKEN_FILE` names. Vercel sets `VERCEL_OIDC_TOKEN` only for builds and `vercel env pull`. The token
 * rotates, so read it for each call.
 */
export async function readVercelRuntimeOidcToken(): Promise<string | undefined> {
  // SAFETY: Vercel Functions define this global, and `@vercel/oidc` reads the same shape.
  const requestContext = Reflect.get(globalThis, Symbol.for("@vercel/request-context")) as { get?: () => { headers?: Record<string, string> } | undefined } | undefined
  return requestContext?.get?.()?.headers?.["x-vercel-oidc-token"] || await readVercelOidcTokenFile()
}
