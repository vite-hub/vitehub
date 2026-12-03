import { describe, expect, it } from "vitest"

import { anthropic, cliproxy } from "../src/index.ts"
import { coolDownAiGatewayKey, resolveAiGatewayRoute, resolveAiGatewaySecret } from "../src/internal.ts"

const keys = (...values: (string | undefined)[]) => values.map(value => () => value)

describe("AI gateway key pool", () => {
  it("selects the next key for each resolution and labels it by position", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", "key-b", "key-c") })
    const routes = []
    for (let index = 0; index < 4; index++) routes.push(await resolveAiGatewayRoute(gateway, "claude-code", {}))
    expect(routes.map(route => route.apiKey)).toEqual(["key-a", "key-b", "key-c", "key-a"])
    expect(routes.map(route => route.keyLabel)).toEqual(["anthropic#1", "anthropic#2", "anthropic#3", "anthropic#1"])
  })

  it("skips keys that resolve to nothing and keeps their position in the label", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", undefined, "key-c", "  ") })
    const routes = []
    for (let index = 0; index < 3; index++) routes.push(await resolveAiGatewayRoute(gateway, "claude-code", {}))
    expect(routes.map(route => route.keyLabel)).toEqual(["anthropic#1", "anthropic#3", "anthropic#1"])
  })

  it("fails like a missing key when no key resolves", async () => {
    await expect(resolveAiGatewayRoute(anthropic({ apiKey: keys(undefined, undefined) }), "claude-code", {})).rejects.toMatchObject({ code: "GATEWAYS_R0002" })
    await expect(resolveAiGatewayRoute(anthropic({ apiKey: [] }), "claude-code", {})).rejects.toMatchObject({ code: "GATEWAYS_R0002" })
  })

  it("rests a key until its reset time and uses it again afterwards", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", "key-b") })
    coolDownAiGatewayKey(gateway, "key-a", Date.now() + 60_000)
    const resting = []
    for (let index = 0; index < 3; index++) resting.push((await resolveAiGatewayRoute(gateway, "claude-code", {})).keyLabel)
    expect(resting).toEqual(["anthropic#2", "anthropic#2", "anthropic#2"])
    coolDownAiGatewayKey(gateway, "key-a", Date.now() - 1)
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {})).keyLabel).toBe("anthropic#1")
  })

  it("uses the key that rests the shortest when every key rests", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", "key-b") })
    coolDownAiGatewayKey(gateway, "key-a", Date.now() + 120_000)
    coolDownAiGatewayKey(gateway, "key-b", Date.now() + 60_000)
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {})).keyLabel).toBe("anthropic#2")
  })

  it("does not rotate when a caller only inspects", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", "key-b") })
    await resolveAiGatewayRoute(gateway, "claude-code", {}, { peek: true })
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {})).keyLabel).toBe("anthropic#1")
  })

  it("does not rest a different credential resolved at the same position", async () => {
    let primary = "key-a"
    const gateway = anthropic({ apiKey: [() => primary, "key-b"] })
    const rejected = await resolveAiGatewayRoute(gateway, "claude-code", {}, { peek: true })
    coolDownAiGatewayKey(gateway, rejected.apiKey, Date.now() + 60_000)
    primary = "key-c"
    expect(await resolveAiGatewayRoute(gateway, "claude-code", {})).toMatchObject({ apiKey: "key-c", keyLabel: "anthropic#1" })
    primary = "key-a"
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {}, { peek: true })).apiKey).toBe("key-b")
  })

  it("accepts sealed secrets and plain strings in one list, on any preset", async () => {
    const gateway = cliproxy({ url: "https://proxy.example", apiKey: ["key-a", { unseal: () => "key-b" }] })
    expect((await resolveAiGatewayRoute(gateway, "codex", {})).keyLabel).toBe("cliproxy#1")
    expect(await resolveAiGatewayRoute(gateway, "codex", {})).toMatchObject({ apiKey: "key-b", keyLabel: "cliproxy#2" })
  })

  it("keeps a single key without a label", async () => {
    const route = await resolveAiGatewayRoute(anthropic({ apiKey: "key-a" }), "claude-code", {})
    expect(route.apiKey).toBe("key-a")
    expect(route).not.toHaveProperty("keyLabel")
    expect(await resolveAiGatewaySecret(["key-x", "key-y"], {})).toBe("key-x")
  })

  it("rejects a list entry that is not a secret", () => {
    // @ts-expect-error A number is not a secret.
    expect(() => anthropic({ apiKey: [1] })).toThrow("apiKey must be")
  })

  it("rejects key lists in headers", () => {
    expect(() => anthropic({ headers: { "x-tenant": ["a", "b"] as never } })).toThrow('header "x-tenant" must be')
  })
})
