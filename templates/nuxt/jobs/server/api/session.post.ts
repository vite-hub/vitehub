import { defineEventHandler, HTTPError, readBody, setCookie } from "h3"
import { useServerEnv } from "vite-hub/env"

import { adminCookie, tokenDigest } from "../utils/admin"

export default defineEventHandler(async (event) => {
  const expected = useServerEnv(event).admin.token
  const body = await readBody<{ token?: string }>(event)
  if (!expected || !body?.token || await tokenDigest(body.token) !== await tokenDigest(expected)) throw new HTTPError({ status: 401, message: "Wrong token." })
  // The cookie holds a digest of the token, not the token.
  setCookie(event, adminCookie, await tokenDigest(expected), { httpOnly: true, sameSite: "lax", secure: !import.meta.dev, path: "/", maxAge: 60 * 60 * 24 * 30 })
  return new Response(null, { status: 204 })
})
