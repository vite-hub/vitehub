import { createHmac } from "node:crypto"

import { readConsolePublicKeys } from "@vite-hub/internal/console-signature"

export function signedSessionCookie(token: string, secret: string, secure = false): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64")
  return `${secure ? "__Secure-" : ""}better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`
}

export function firstCookie(response: Response): string {
  return response.headers.getSetCookie()[0]!.split(";")[0]!
}

export function cookieHeader(...responses: Response[]): string {
  const cookies = new Map<string, string>()
  for (const value of responses.flatMap(response => response.headers.getSetCookie())) {
    const pair = value.split(";")[0]!
    const name = pair.slice(0, pair.indexOf("="))
    if (/;\s*max-age=0(?:;|$)/i.test(value)) cookies.delete(name)
    else cookies.set(name, pair)
  }
  return [...cookies.values()].join("; ")
}

export function decodeCallerHeader(headers: Headers): Record<string, unknown> {
  return JSON.parse(Buffer.from(headers.get("x-vitehub-caller") ?? "", "base64url").toString()) as Record<string, unknown>
}

export function publicKeysFor(entries: Record<string, string | undefined>) {
  const keys = readConsolePublicKeys(entries)
  if (!(keys instanceof Map)) throw new Error(keys.message)
  return keys
}

export function jsonPost(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
    method: "POST",
  })
}
