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
