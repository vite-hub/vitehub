import { describe, expect, it, vi } from "vitest"

import { checkInboundWebhook, inboundWebhookHeader, resolveInboundWebhookSecrets } from "../src/verify.ts"

async function githubSignature(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))
  return `sha256=${Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")}`
}

function post(headers: Record<string, string> = {}, body = "{}"): Request {
  return new Request("https://example.com/hook", { body, headers, method: "POST" })
}

describe("inbound webhook check", () => {
  it("passes a GitHub signature that any one of the rotated secrets made", async () => {
    const body = "{\"id\":1}"
    const source = { signature: "github" as const, secret: () => "new-secret, old-secret" }
    const result = await checkInboundWebhook([source], post({ "x-hub-signature-256": await githubSignature("old-secret", body) }, body), { context: undefined })
    expect(result).toEqual({ verified: true, source })
  })

  it("rejects a wrong signature and a missing header", async () => {
    const source = { signature: "bearer" as const, secret: () => "token" }
    await expect(checkInboundWebhook([source], post({ authorization: "Bearer other" }), { context: undefined }))
      .resolves.toEqual({ verified: false, reason: "unverified" })
    await expect(checkInboundWebhook([source], post(), { context: undefined }))
      .resolves.toEqual({ verified: false, reason: "header-missing", source, header: "authorization" })
  })

  it("rejects a request without a signature header by default, and passes it only with allowUnsigned", async () => {
    const source = { signature: "github" as const, secret: () => "secret" }
    await expect(checkInboundWebhook([source], post(), { context: undefined }))
      .resolves.toEqual({ verified: false, reason: "header-missing", source, header: "x-hub-signature-256" })
    await expect(checkInboundWebhook([source], post(), { context: undefined, allowUnsigned: true }))
      .resolves.toEqual({ verified: true, unsigned: true })
  })

  it("rejects a missing custom verifier header without calling the verifier", async () => {
    const verify = vi.fn(() => true)
    const source = { header: "x-signature", secret: () => "secret", signature: { verify } }
    await expect(checkInboundWebhook([source], post(), { context: undefined }))
      .resolves.toEqual({ verified: false, reason: "header-missing", source, header: "x-signature" })
    expect(verify).not.toHaveBeenCalled()
    await expect(checkInboundWebhook([source], post(), { context: undefined, allowUnsigned: true })).resolves.toMatchObject({ verified: true })
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ header: "" }))
  })

  it("names the reason when the secret is unset or verification is not configured", async () => {
    const unset = { signature: "token" as const, header: "x-token", secret: () => undefined }
    await expect(checkInboundWebhook([unset], post({ "x-token": "value" }), { context: undefined }))
      .resolves.toMatchObject({ verified: false, reason: "secret-unset", header: "x-token" })
    await expect(checkInboundWebhook([{ secret: () => "value" }], post(), { context: undefined }))
      .resolves.toMatchObject({ verified: false, reason: "header-unset" })
    await expect(checkInboundWebhook([{}], post(), { context: undefined }))
      .resolves.toMatchObject({ verified: false, reason: "unconfigured" })
    await expect(checkInboundWebhook([{ secret: false }], post(), { context: undefined }))
      .resolves.toMatchObject({ verified: true, unsigned: true })
  })

  it("gives the caller context to secret functions and verifiers", async () => {
    const verify = vi.fn(({ context, secret }: { context: { tenant: string }, secret: string }) => context.tenant === "acme" && secret === "acme-secret")
    const source = { secret: { resolve: (context: { tenant: string }) => `${context.tenant}-secret` }, signature: { verify } }
    await expect(checkInboundWebhook([source], post(), { context: { tenant: "acme" } })).resolves.toMatchObject({ verified: true })
    expect(verify).toHaveBeenCalledOnce()
  })

  it("resolves sealed and invalid secrets, and uses the default header of each signature", async () => {
    await expect(resolveInboundWebhookSecrets({ unseal: () => "a,b" }, undefined)).resolves.toEqual(["a", "b"])
    await expect(resolveInboundWebhookSecrets(() => ({ unseal: () => "" }), undefined)).resolves.toBeUndefined()
    await expect(checkInboundWebhook([{ signature: "token", header: "x-token", secret: () => 42 as unknown as string }], post({ "x-token": "x" }), { context: undefined }))
      .resolves.toMatchObject({ verified: false, reason: "secret-invalid" })
    expect(inboundWebhookHeader({ signature: "stripe" })).toBe("stripe-signature")
    expect(inboundWebhookHeader({ signature: "github", header: "x-custom" })).toBe("x-custom")
    expect(inboundWebhookHeader({ signature: { verify: () => true } })).toBeUndefined()
  })
})
