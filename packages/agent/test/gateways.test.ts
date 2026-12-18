import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { discoverAgentGatewayEnv } from "../src/channel-env-discovery.ts"
import { anthropic, cliproxy, cloudflare, cloudflareAccess, defineAiGateway, litellm, ollama, openai, openrouter, typesafe, vercel } from "@vite-hub/gateways"
import { claudeCodeDriver, codexDriver, defineAgent } from "../src/index.ts"
import { createAgentInspectionMetadata } from "../src/workspace-agent.ts"
import { languageModel } from "@vite-hub/gateways/ai-sdk"
import { normalizeAgentDriver } from "../src/internal/agent-driver.ts"
import { materializeAgentModel } from "../src/internal/agent-model.ts"
import { resolveAgentDriverGateway } from "../src/internal/agent-gateway.ts"

const context = { purpose: "inspection" } as never

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("gateway presets", () => {
  it("maps each preset to the base URLs its routes expect", () => {
    expect(cliproxy({ url: "https://proxy.example/v1/" }).baseURL).toEqual({ "codex": "https://proxy.example/v1", "claude-code": "https://proxy.example", "gemini": "https://proxy.example", "openai-compatible": "https://proxy.example/v1" })
    expect(litellm({ url: "http://litellm:4000" }).baseURL).toEqual({ "codex": "http://litellm:4000/v1", "claude-code": "http://litellm:4000", "gemini": "http://litellm:4000", "openai-compatible": "http://litellm:4000/v1" })
    expect(ollama({ url: "http://gpu:11434" }).baseURL).toEqual({ "codex": "http://gpu:11434/v1", "claude-code": "http://gpu:11434", "openai-compatible": "http://gpu:11434/v1" })
    expect(openrouter().baseURL).toEqual({ "codex": "https://openrouter.ai/api/v1", "claude-code": "https://openrouter.ai/api", "openai-compatible": "https://openrouter.ai/api/v1" })
    expect(vercel().baseURL).toEqual({ "codex": "https://ai-gateway.vercel.sh/codex/v1", "claude-code": "https://ai-gateway.vercel.sh/claude-code", "openai-compatible": "https://ai-gateway.vercel.sh/v1" })
    expect(openai().baseURL).toEqual({ "codex": "https://api.openai.com/v1", "openai-compatible": "https://api.openai.com/v1" })
    expect(anthropic().baseURL).toEqual({ "claude-code": "https://api.anthropic.com" })
  })

  it("rejects an empty explicit URL", () => {
    expect(() => cliproxy({ url: " " })).toThrow("cliproxy({ url })")
  })

  it("validates custom gateways", () => {
    expect(() => defineAiGateway({ name: "x", baseURL: {} })).toThrow('must set a baseURL for "codex", "claude-code", "gemini", "openai-compatible"')
    expect(() => defineAiGateway({ name: "x", baseURL: { codex: "ftp://proxy" }, apiKey: "k" })).toThrow("http or https URL")
    expect(() => defineAiGateway({ name: "x", baseURL: { codex: "https://proxy" } })).toThrow("needs apiKey or apiKeyEnv")
    expect(() => defineAiGateway({ name: "x", baseURL: { codex: "https://proxy" }, apiKey: "k", headers: { "bad header": "v" } })).toThrow("not a valid HTTP header name")
    expect(() => defineAiGateway({ name: "x", baseURL: { codex: "https://proxy" }, apiKey: "k", headers: { Authorization: "v" } })).toThrow("sets the API key with apiKey")
    expect(() => defineAiGateway({ name: "x", baseURL: { codex: "https://proxy" }, apiKey: "k", url: "https://proxy" } as never)).toThrow("does not support: url")
  })
})

describe("gateway resolution", () => {
  it("selects a generated Codex provider and keeps secrets out of the arguments", async () => {
    const gateway = cliproxy({
      url: "https://proxy.example",
      apiKey: { unseal: () => "proxy-key" },
      headers: { "CF-Access-Client-Id": "client-id", "CF-Access-Client-Secret": async () => "client-secret" },
    })

    const resolved = await resolveAgentDriverGateway(gateway, "codex", context)

    expect(resolved.environment).toEqual({
      VITEHUB_GATEWAY_API_KEY: "proxy-key",
      VITEHUB_GATEWAY_HEADER_0: "client-id",
      VITEHUB_GATEWAY_HEADER_1: "client-secret",
    })
    expect(resolved.launchArgs).toBe([
      '-c "model_provider=\\"vitehub\\""',
      '-c "model_providers.vitehub.name=\\"cliproxy\\""',
      '-c "model_providers.vitehub.base_url=\\"https://proxy.example/v1\\""',
      '-c "model_providers.vitehub.wire_api=\\"responses\\""',
      '-c "model_providers.vitehub.stream_max_retries=10"',
      '-c "model_providers.vitehub.env_key=\\"VITEHUB_GATEWAY_API_KEY\\""',
      '-c "model_providers.vitehub.env_http_headers={\\"CF-Access-Client-Id\\"=\\"VITEHUB_GATEWAY_HEADER_0\\",\\"CF-Access-Client-Secret\\"=\\"VITEHUB_GATEWAY_HEADER_1\\"}"',
    ].join(" "))
    expect(resolved.launchArgs).not.toContain("proxy-key")
    expect(resolved.launchArgs).not.toContain("client-secret")
  })

  it("sends an x-api-key gateway key as a Codex header", async () => {
    const gateway = defineAiGateway({ name: "keyed", baseURL: { codex: "https://keyed.example/v1" }, apiKey: "k", auth: "x-api-key" })
    const resolved = await resolveAgentDriverGateway(gateway, "codex", context)
    expect(resolved.launchArgs).not.toContain("env_key")
    expect(resolved.launchArgs).toContain('env_http_headers={\\"x-api-key\\"=\\"VITEHUB_GATEWAY_API_KEY\\"}')
  })

  it("sets the Claude Code gateway environment", async () => {
    vi.stubEnv("AI_GATEWAY_API_KEY", "vercel-key")
    expect(await resolveAgentDriverGateway(vercel({ headers: { "X-Team": "quiver" } }), "claude-code", context)).toEqual({
      ownedEnv: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS"],
      environment: {
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_AUTH_TOKEN: "vercel-key",
        ANTHROPIC_BASE_URL: "https://ai-gateway.vercel.sh/claude-code",
        ANTHROPIC_CUSTOM_HEADERS: "X-Team: quiver",
      },
    })
    vi.stubEnv("ANTHROPIC_API_KEY", "anthropic-key")
    expect((await resolveAgentDriverGateway(anthropic(), "claude-code", context)).environment).toMatchObject({
      ANTHROPIC_API_KEY: "anthropic-key",
      ANTHROPIC_AUTH_TOKEN: "",
    })
  })

  it("gives Claude Code and Codex the access token of a federation gateway", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "stored-anthropic-key")
    const exchanges: string[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      exchanges.push(String(input))
      return Response.json({ access_token: `access-${exchanges.length}`, expires_in: 3600 })
    })
    const claude = anthropic({ federation: { federationRuleId: "fdrl_1", identityToken: async () => "jwt", organizationId: "org_1" } })
    expect((await resolveAgentDriverGateway(claude, "claude-code", context)).environment).toEqual({
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "access-1",
      ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      ANTHROPIC_CUSTOM_HEADERS: "",
    })
    const codex = openai({ federation: { identityProviderId: "idp_1", identityToken: async () => "jwt", serviceAccountId: "sa_1" } })
    expect((await resolveAgentDriverGateway(codex, "codex", context)).environment).toEqual({ VITEHUB_GATEWAY_API_KEY: "access-2" })
    expect(exchanges).toEqual(["https://api.anthropic.com/v1/oauth/token", "https://auth.openai.com/oauth/token"])
  })

  it("reads the preset key variable and names it when it is missing", async () => {
    vi.stubEnv("CLIPROXY_API_KEY", "")
    await expect(resolveAgentDriverGateway(cliproxy({ url: "https://proxy.example" }), "codex", context)).rejects.toThrow("Set CLIPROXY_API_KEY, or pass apiKey")
    vi.stubEnv("CLIPROXY_API_KEY", "env-key")
    expect((await resolveAgentDriverGateway(cliproxy({ url: "https://proxy.example" }), "codex", context)).environment.VITEHUB_GATEWAY_API_KEY).toBe("env-key")
    expect((await resolveAgentDriverGateway(ollama(), "claude-code", context)).environment.ANTHROPIC_AUTH_TOKEN).toBe("ollama")
  })

  it("fails an explicit undefined key instead of using the preset variable", async () => {
    vi.stubEnv("AI_GATEWAY_API_KEY", "ambient-key")
    const optionalKey: string | undefined = undefined
    await expect(resolveAgentDriverGateway(vercel({ apiKey: optionalKey }), "codex", context)).rejects.toThrow('Gateway "vercel" apiKey resolved to an empty value')
    await expect(resolveAgentDriverGateway(ollama({ apiKey: optionalKey }), "codex", context)).rejects.toThrow('Gateway "ollama" apiKey resolved to an empty value')
    const header = cliproxy({ url: "https://proxy.example", apiKey: "k", headers: { "CF-Access-Client-Id": optionalKey } })
    await expect(resolveAgentDriverGateway(header, "codex", context)).rejects.toThrow('header "CF-Access-Client-Id" resolved to an empty value')
  })

  it("rejects empty header values instead of letting Codex drop them", async () => {
    const gateway = cliproxy({ url: "https://proxy.example", apiKey: "k", headers: { "CF-Access-Client-Id": () => undefined } })
    await expect(resolveAgentDriverGateway(gateway, "codex", context)).rejects.toThrow('header "CF-Access-Client-Id" resolved to an empty value')
  })
})

describe("gateway Server Env", () => {
  it("reads the URL and key of a hosted preset for each invocation", async () => {
    vi.stubEnv("CLIPROXY_URL", "https://env-proxy.example/v1/")
    vi.stubEnv("CLIPROXY_API_KEY", "env-key")
    const gateway = cliproxy()
    expect((await resolveAgentDriverGateway(gateway, "claude-code", context)).environment).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: "env-key",
      ANTHROPIC_BASE_URL: "https://env-proxy.example",
    })
    vi.stubEnv("CLIPROXY_URL", "https://rotated.example")
    expect((await resolveAgentDriverGateway(gateway, "codex", context)).launchArgs).toContain('base_url=\\"https://rotated.example/v1\\"')
  })

  it("reads canonical VITEHUB_ names before vendor names", async () => {
    vi.stubEnv("CLIPROXY_URL", "https://vendor.example")
    vi.stubEnv("VITEHUB_CLIPROXY_URL", "https://canonical.example")
    vi.stubEnv("CLIPROXY_API_KEY", "vendor-key")
    vi.stubEnv("VITEHUB_CLIPROXY_API_KEY", "")
    vi.stubEnv("CF_ACCESS_CLIENT_ID", "vendor-id")
    vi.stubEnv("VITEHUB_CLOUDFLARE_ACCESS_CLIENT_ID", "canonical-id")
    vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "secret")
    const resolved = await resolveAgentDriverGateway(cliproxy({ headers: cloudflareAccess() }), "claude-code", context)
    expect(resolved.environment).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: "vendor-key",
      ANTHROPIC_BASE_URL: "https://canonical.example",
      ANTHROPIC_CUSTOM_HEADERS: "CF-Access-Client-Id: canonical-id\nCF-Access-Client-Secret: secret",
    })
  })

  it("names the URL variable when it is missing", async () => {
    vi.stubEnv("CLIPROXY_URL", "")
    vi.stubEnv("LITELLM_URL", "")
    await expect(resolveAgentDriverGateway(cliproxy({ apiKey: "k" }), "codex", context)).rejects.toThrow('Gateway "cliproxy" needs a URL. Set CLIPROXY_URL, or pass url.')
    await expect(resolveAgentDriverGateway(litellm({ apiKey: "k" }), "codex", context)).rejects.toThrow("Set LITELLM_URL, or pass url.")
  })

  it("defaults Ollama to a local server without a key", async () => {
    vi.stubEnv("OLLAMA_URL", "")
    vi.stubEnv("OLLAMA_API_KEY", "")
    expect((await resolveAgentDriverGateway(ollama(), "claude-code", context)).environment).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: "ollama",
      ANTHROPIC_BASE_URL: "http://localhost:11434",
    })
  })

  it("reads Cloudflare Access service-token headers", async () => {
    vi.stubEnv("CF_ACCESS_CLIENT_ID", "client-id")
    vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "client-secret")
    const gateway = cliproxy({ url: "https://proxy.example", apiKey: "k", headers: cloudflareAccess() })
    expect((await resolveAgentDriverGateway(gateway, "claude-code", context)).environment.ANTHROPIC_CUSTOM_HEADERS)
      .toBe("CF-Access-Client-Id: client-id\nCF-Access-Client-Secret: client-secret")
    vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "")
    await expect(resolveAgentDriverGateway(gateway, "codex", context)).rejects.toThrow("Set CF_ACCESS_CLIENT_SECRET, or pass cloudflareAccess({ clientSecret })")
    vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "env-secret")
    const unset = cliproxy({ url: "https://proxy.example", apiKey: "k", headers: cloudflareAccess({ clientSecret: undefined }) })
    await expect(resolveAgentDriverGateway(unset, "codex", context)).rejects.toThrow('header "CF-Access-Client-Secret" resolved to an empty value')
    const explicit = cliproxy({ url: "https://proxy.example", apiKey: "k", headers: cloudflareAccess({ clientId: "id", clientSecret: { unseal: () => "secret" } }) })
    expect((await resolveAgentDriverGateway(explicit, "codex", context)).environment).toMatchObject({ VITEHUB_GATEWAY_HEADER_0: "id", VITEHUB_GATEWAY_HEADER_1: "secret" })
  })

  it("declares optional Server Env for the presets that Agents use", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-gateway-env-"))
    try {
      await mkdir(join(root, "server", "agents", "dev"), { recursive: true })
      await mkdir(join(root, "server", "agents", "plain"), { recursive: true })
      await writeFile(join(root, "server", "agents", "dev", "agent.ts"), [
        `import { defineAgent } from "vite-hub/agent"`,
        `import { cliproxy, cloudflareAccess as access } from "vite-hub/gateways"`,
        `export default defineAgent({ driver: codexDriver({ gateway: cliproxy({ headers: access() }) }) })`,
      ].join("\n"))
      await mkdir(join(root, "server", "agents", "labels"), { recursive: true })
      await writeFile(join(root, "server", "agents", "labels", "agent.ts"), [
        `import { defineAgent } from "vite-hub/agent"`,
        `import { cloudflare } from "vite-hub/gateways"`,
        `const gateway = cloudflare()`,
        `export default defineAgent({ driver: { run: async ({ prompt }) => ({ output: await gateway.ask(prompt, {}) }) } })`,
      ].join("\n"))
      await writeFile(join(root, "server", "agents", "plain", "agent.ts"), [
        `import { defineAgent } from "vite-hub/agent"`,
        `const vercel = () => ({})`,
        `export default defineAgent({ driver: codexDriver({ gateway: vercel() }) })`,
      ].join("\n"))

      expect(discoverAgentGatewayEnv({ rootDir: root })).toEqual({
        cliproxy: {
          apiKey: { names: ["CLIPROXY_API_KEY"], required: false, secret: true, description: expect.any(String) },
          url: { names: ["CLIPROXY_URL"], required: false, secret: false, description: expect.any(String) },
        },
        cloudflare: {
          accountId: { names: ["CLOUDFLARE_ACCOUNT_ID"], required: false, secret: false, description: expect.any(String) },
          gatewayId: { names: ["CLOUDFLARE_AI_GATEWAY_ID"], required: false, secret: false, description: expect.any(String) },
          providerApiKey: { names: ["CLOUDFLARE_AI_GATEWAY_API_KEY"], required: false, secret: true, description: expect.any(String) },
          slug: { names: ["CLOUDFLARE_AI_GATEWAY_SLUG"], required: false, secret: false, description: expect.any(String) },
          token: { names: ["CLOUDFLARE_AI_GATEWAY_TOKEN"], required: false, secret: true, description: expect.any(String) },
          typesafeApiKey: { names: ["TYPESAFE_API_KEY"], required: false, secret: true, description: expect.any(String) },
        },
        cloudflareAccess: {
          clientId: { names: ["CF_ACCESS_CLIENT_ID"], required: false, secret: true, description: expect.any(String) },
          clientSecret: { names: ["CF_ACCESS_CLIENT_SECRET"], required: false, secret: true, description: expect.any(String) },
        },
      })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})

describe("gateway Server Env from server files", () => {
  it("declares the presets that any server file uses, such as a Channel that asks a question", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-gateway-env-"))
    try {
      await mkdir(join(root, "server", "channels", "airtable"), { recursive: true })
      await mkdir(join(root, "server", "utils"), { recursive: true })
      await writeFile(join(root, "server", "channels", "airtable", "duplicates.ts"), [
        `import { defineChannel } from "vite-hub/channels"`,
        `import { defineChoices } from "vite-hub/choices"`,
        `import { vercel } from "vite-hub/gateways"`,
        `export const duplicates = defineChoices({ gateway: vercel(), groups: { duplicate: { label: "Duplicate", multiple: false, options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] } } })`,
        `export default defineChannel({})`,
      ].join("\n"))
      await writeFile(join(root, "server", "utils", "jev.ts"), [
        `import { openrouter } from "@vite-hub/gateways"`,
        `export const jev = openrouter()`,
      ].join("\n"))
      await writeFile(join(root, "server", "utils", "plain.ts"), `export const anthropic = () => ({})\nanthropic()\n`)
      await writeFile(join(root, "server", "utils", "jev.test.ts"), `import { openai } from "vite-hub/gateways"\nopenai()\n`)

      expect(discoverAgentGatewayEnv({ rootDir: root })).toEqual({
        openrouter: { apiKey: { names: ["OPENROUTER_API_KEY"], required: false, secret: true, description: expect.any(String) } },
        vercel: {
          apiKey: { names: ["AI_GATEWAY_API_KEY"], required: false, secret: true, description: expect.any(String) },
          oidcToken: { names: ["VERCEL_OIDC_TOKEN"], required: false, secret: true, description: expect.any(String) },
        },
      })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})

describe("AI SDK models through a gateway", () => {
  it("runs an AI SDK model Driver on languageModel() without the Vercel AI Gateway", async () => {
    const model = languageModel(openrouter({ apiKey: "k" }), "google/gemini-3-flash")
    expect(() => defineAgent({ driver: { model } })).not.toThrow()
    await expect(materializeAgentModel(model, {})).resolves.toBe(model)
  })
})

describe("driver.gateway", () => {
  it("replaces inherited Codex credentials and reports the gateway", () => {
    const parent = defineAgent({ name: "stable", driver: codexDriver({ credentials: () => "{}" }) })
    const agent = defineAgent({ extends: parent, name: "dev", driver: { gateway: cliproxy({ url: "https://proxy.example", apiKey: "k" }) } })
    const metadata = createAgentInspectionMetadata(agent).config?.driver
    expect(metadata?.provider).toMatchObject({ gateway: "cliproxy" })
    expect(metadata?.provider).not.toHaveProperty("credentials")
    expect(metadata?.executionAuthority.credentials).toBe("provisioned")
  })

  it("skips credential-only rules for credentials that a gateway replaces", () => {
    const parent = defineAgent({ name: "stable", driver: codexDriver({ credentials: () => "{}", credentialProfile: "stable" }) })
    expect(() => defineAgent({
      extends: parent,
      name: "dev",
      driver: { gateway: cliproxy({ url: "https://proxy.example", apiKey: "k" }), providerSettings: { shadowHomePath: "/tmp/codex" }, env: { CODEX_HOME: "/tmp/codex" } },
    })).not.toThrow()
    const child = defineAgent({ extends: defineAgent({ name: "stable", driver: codexDriver({ credentials: () => "{}" }) }), name: "dev", driver: { gateway: cliproxy({ url: "https://proxy.example", apiKey: "k" }), sessionStorePath: ".vitehub/sessions.db" } })
    expect(createAgentInspectionMetadata(child).config?.driver.provider).toMatchObject({ gateway: "cliproxy", sessionStore: "sqlite" })
  })

  it("rejects a gateway that does not serve the Driver", () => {
    // @ts-expect-error The Claude Code Driver type accepts only gateways with a claude-code URL.
    expect(() => defineAgent({ driver: claudeCodeDriver({ gateway: openai() }) })).toThrow('Gateway "openai" does not serve the claude-code Driver')
    // @ts-expect-error The Codex Driver type accepts only gateways with a codex URL.
    expect(() => defineAgent({ driver: codexDriver({ gateway: typesafe({ apiKey: "k" }) }) })).toThrow('Gateway "typesafe" does not serve the codex Driver')
    // @ts-expect-error cloudflare() serves AI SDK models and ask(), not Drivers.
    expect(() => defineAgent({ driver: codexDriver({ gateway: cloudflare({ typesafeApiKey: "k" }) }) })).toThrow('Gateway "cloudflare" does not serve the codex Driver')
  })

  it("routes Driver requests through a gateway that also answers Jev questions", async () => {
    const gateway = vercel({ apiKey: "gateway-key" })
    expect(() => defineAgent({ driver: codexDriver({ gateway }) })).not.toThrow()
    expect((await resolveAgentDriverGateway(gateway, "codex", context)).environment).toEqual({ VITEHUB_GATEWAY_API_KEY: "gateway-key" })
  })

  it("rejects driver.env values that the gateway owns", () => {
    expect(() => normalizeAgentDriver({
      driver: claudeCodeDriver({ env: { ANTHROPIC_BASE_URL: "https://other.example" }, gateway: vercel() }),
    })).toThrow("driver.gateway }) sets ANTHROPIC_BASE_URL")
  })

  it("is not accepted by model drivers", () => {
    expect(() => defineAgent({ driver: { model: "openai/gpt-5", gateway: vercel() } } as never)).toThrow()
  })
})
