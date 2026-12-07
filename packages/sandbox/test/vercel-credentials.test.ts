import { describe, expect, it } from "vitest"

import { resolveSandbox } from "../src/internal/resolve.ts"
import { createVercelRuntime } from "../src/vercel.ts"

import type { VercelSandboxCreateOptions, VercelSandboxNetworkPolicy } from "../src/vercel.ts"

async function createdPolicy(options: Parameters<typeof createVercelRuntime>[0]): Promise<VercelSandboxCreateOptions["networkPolicy"]> {
  let created: VercelSandboxCreateOptions | undefined
  const runtime = createVercelRuntime({
    ...options,
    create: async (input) => {
      created = input
      throw new Error("stop after create")
    },
  })
  await expect((await resolveSandbox({ runtime }, {})).open()).rejects.toThrow()
  return created?.networkPolicy
}

const token = { hosts: ["api.example.com"], value: "secret" }

describe("Vercel credentials", () => {
  it("pins the HTTP Host header to the credential host", async () => {
    const policy = await createdPolicy({ credentials: { TOKEN: token } })
    const allow: unknown = typeof policy === "object" ? policy.allow : undefined
    const rules: unknown = typeof allow === "object" && allow !== null ? Reflect.get(allow, "api.example.com") : undefined
    if (!Array.isArray(rules)) throw new Error("The policy has no rules for api.example.com.")
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) expect(rule).toMatchObject({ transform: [{ headers: { Host: "api.example.com" } }] })
  })

  it.each(["*.example.com", "*", "api.*.com"])("rejects the wildcard credential host %s", (host) => {
    expect(() => createVercelRuntime({ credentials: { TOKEN: { hosts: [host], value: "secret" } } }))
      .toThrow(expect.objectContaining({ code: "SANDBOX_NETWORK_POLICY_INVALID" }))
  })

  it.each<VercelSandboxNetworkPolicy>([
    { allow: { "api.example.com": [{ response: { statusCode: 403 } }] } },
    { allow: { "*.example.com": [{ forwardURL: "https://proxy.example.net" }] } },
    { allow: { "*": [{ response: { statusCode: 403 } }] } },
  ])("rejects credentials for a host that has explicit rules: %j", (networkPolicy) => {
    expect(() => createVercelRuntime({ credentials: { TOKEN: token }, networkPolicy }))
      .toThrow(expect.objectContaining({ code: "SANDBOX_NETWORK_POLICY_INVALID" }))
  })

  it("keeps a host with no rules and adds the credential rules", async () => {
    const policy = await createdPolicy({ credentials: { TOKEN: token }, networkPolicy: { allow: { "api.example.com": [], "*.other.com": [{ response: { statusCode: 403 } }] } } })
    expect(policy).toMatchObject({ allow: { "*.other.com": [{ response: { statusCode: 403 } }] } })
  })
})
