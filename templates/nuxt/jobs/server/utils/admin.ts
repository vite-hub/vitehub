import { getCookie, getRequestHeader, HTTPError, type H3Event } from "h3"
import { useServerEnv } from "vite-hub/env"

export const adminCookie = "jobs_admin"

export async function tokenDigest(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("")
}

export async function isAdmin(event: H3Event): Promise<boolean> {
  const token = useServerEnv(event).admin.token?.unseal()
  if (!token) return import.meta.dev
  const bearer = getRequestHeader(event, "authorization")?.replace(/^Bearer /, "")
  const expected = await tokenDigest(token)
  return getCookie(event, adminCookie) === expected || (bearer !== undefined && await tokenDigest(bearer) === expected)
}

export async function requireAdmin(event: H3Event): Promise<void> {
  if (!await isAdmin(event)) throw new HTTPError({ status: 401, message: "Sign in on the Setup page first." })
}
