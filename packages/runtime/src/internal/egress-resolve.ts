/** This build runs on hosts without DNS access, such as Cloudflare Workers, so it cannot read DNS answers. */
export const resolvesHostNames = false

/** Without DNS access, a host name cannot be checked, so this returns `undefined`. */
export async function privateHostAnswer(_hostname: string): Promise<string | undefined> {
  return undefined
}
