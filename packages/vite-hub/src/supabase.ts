/** Connect the native Supabase SDK to the cookies and response headers of one server request. */
import { createServerClient, parseCookieHeader, serializeCookieHeader } from "@supabase/ssr"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { HTTPError } from "nitro/h3"
import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"

import type { AuthError, JwtPayload, SupabaseClient } from "@supabase/supabase-js"
import type { ViteHubContext } from "@vite-hub/runtime/internal/h3"

const clients = new WeakMap<Request, unknown>()

/** Return the caller's Supabase client. Pass the Database type from `supabase gen types typescript`. */
export function useSupabase<Database = unknown>(event: ViteHubContext): SupabaseClient<Database> {
  const { req, res, runtime } = getStandardContext(event)
  const existing = clients.get(req)
  // SAFETY: Database describes the project's schema at compile time. Each request uses one project.
  if (existing) return existing as SupabaseClient<Database>

  const env = runtime?.cloudflare?.env ?? globalThis.process?.env
  const url = env?.SUPABASE_URL
  const key = env?.SUPABASE_PUBLISHABLE_KEY
  if (typeof url !== "string" || !url || typeof key !== "string" || !key.startsWith("sb_publishable_")) {
    throw viteHubErrorDiagnostics.SUPABASE_CONFIG_INVALID()
  }

  const headers = res.headers ??= new Headers()
  headers.set("cache-control", "private, no-store")
  const jar = new Map(parseCookieHeader(req.headers.get("cookie") ?? "").map(cookie => [cookie.name, cookie]))
  const client = createServerClient<Database>(url, key, {
    cookies: {
      getAll: () => Array.from(jar.values()),
      setAll(cookies, cacheHeaders) {
        for (const { name, value, options } of cookies) {
          if (options.maxAge === 0) jar.delete(name)
          else jar.set(name, { name, value })
          headers.append("set-cookie", serializeCookieHeader(name, value, options))
        }
        for (const [name, value] of Object.entries(cacheHeaders)) headers.set(name, value)
      },
    },
  })
  clients.set(req, client)
  return client
}

function authFailure(error: AuthError | null) {
  if (error && (!error.status || error.status >= 500 || error.status === 429)) {
    return new HTTPError({ status: 503, message: "Supabase Auth is unavailable." })
  }
  return new HTTPError({ status: 401, message: "Sign in with Supabase." })
}

/**
 * Verify the caller's access token and return the native client and verified claims.
 * With `mfa: "required"` every caller needs aal2. With `"enrolled"` only users with a verified factor need it.
 */
export async function requireSupabaseUser<Database = unknown>(event: ViteHubContext, options: { mfa?: "required" | "enrolled" } = {}): Promise<{ claims: JwtPayload, supabase: SupabaseClient<Database> }> {
  const supabase = useSupabase<Database>(event)
  const { data, error } = await supabase.auth.getClaims()
  if (!data?.claims.sub || data.claims.is_anonymous) throw authFailure(error)
  const { claims } = data
  if (options.mfa && claims.aal !== "aal2") {
    const { data: account, error } = await supabase.auth.getUser()
    if (error || account.user.id !== claims.sub) throw authFailure(error)
    const enrolled = account.user.factors?.some(factor => factor.status === "verified")
    if (enrolled || options.mfa === "required") {
      throw new HTTPError({
        status: 403,
        message: "Complete multi-factor authentication.",
        data: { code: "SUPABASE_MFA_REQUIRED", action: enrolled ? "challenge" : "enroll" },
      })
    }
  }
  return { claims, supabase }
}
