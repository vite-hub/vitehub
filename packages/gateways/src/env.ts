import type { AiGatewayContext } from "./types.ts"

/** One preset value that is read from the environment when the preset does not receive it. */
export interface AiGatewayEnvField {
  /** Vendor variable names in lookup order, after the `VITEHUB_` name. */
  names: readonly [string, ...string[]]
  secret?: true
  /** What the value unlocks, in one sentence. Server Env shows it next to the declaration. */
  description: string
}

/** The presets that read the environment. */
export type AiGatewayEnvPreset = "aiapiNetwork" | "alibaba" | "anthropic" | "cliproxy" | "cloudflare" | "cloudflareAccess" | "deepseek" | "emulate" | "google" | "litellm" | "minimax" | "moonshot" | "ollama" | "openai" | "openrouter" | "trustedrouter" | "typesafe" | "vercel" | "zai"

export const aiGatewayEnv: Readonly<Record<AiGatewayEnvPreset, Readonly<Record<string, AiGatewayEnvField>>>> = {
  aiapiNetwork: { apiKey: { names: ["AIAPI_NETWORK_API_KEY"], secret: true, description: "AI API (aiapi.network) key for model requests through AI API." } },
  alibaba: { apiKey: { names: ["DASHSCOPE_API_KEY"], secret: true, description: "Alibaba Cloud Model Studio API key for Qwen model requests." } },
  anthropic: { apiKey: { names: ["ANTHROPIC_API_KEY"], secret: true, description: "Anthropic API key for Claude model requests." } },
  cliproxy: { apiKey: { names: ["CLIPROXY_API_KEY"], secret: true, description: "CLIProxyAPI key for model requests through your proxy." }, url: { names: ["CLIPROXY_URL"], description: "URL of your CLIProxyAPI server." } },
  cloudflare: {
    accountId: { names: ["CLOUDFLARE_ACCOUNT_ID"], description: "Cloudflare account ID of the AI Gateway." },
    gatewayId: { names: ["CLOUDFLARE_AI_GATEWAY_ID"], description: "Cloudflare AI Gateway ID." },
    providerApiKey: { names: ["CLOUDFLARE_AI_GATEWAY_API_KEY"], secret: true, description: "Provider API key that Cloudflare AI Gateway forwards with model requests." },
    slug: { names: ["CLOUDFLARE_AI_GATEWAY_SLUG"], description: "Custom provider slug that Cloudflare AI Gateway uses for Jev questions." },
    token: { names: ["CLOUDFLARE_AI_GATEWAY_TOKEN"], secret: true, description: "Cloudflare AI Gateway token for an authenticated gateway." },
    typesafeApiKey: { names: ["TYPESAFE_API_KEY"], secret: true, description: "TypeSafe API key that Cloudflare AI Gateway forwards for Jev questions." },
  },
  cloudflareAccess: { clientId: { names: ["CF_ACCESS_CLIENT_ID"], secret: true, description: "Cloudflare Access service token client ID for a gateway behind Access." }, clientSecret: { names: ["CF_ACCESS_CLIENT_SECRET"], secret: true, description: "Cloudflare Access service token client secret for a gateway behind Access." } },
  deepseek: { apiKey: { names: ["DEEPSEEK_API_KEY"], secret: true, description: "DeepSeek API key for DeepSeek model requests." } },
  emulate: { url: { names: ["VITEHUB_EMULATE_URL"], description: "URL of the AI emulator, http://localhost:4014 when it is not set." } },
  google: { apiKey: { names: ["GEMINI_API_KEY"], secret: true, description: "Gemini API key for Google model requests." } },
  litellm: { apiKey: { names: ["LITELLM_API_KEY"], secret: true, description: "LiteLLM Proxy key for model requests through your proxy." }, url: { names: ["LITELLM_URL"], description: "URL of your LiteLLM Proxy server." } },
  minimax: { apiKey: { names: ["MINIMAX_API_KEY"], secret: true, description: "MiniMax API key for MiniMax model requests." } },
  moonshot: { apiKey: { names: ["MOONSHOT_API_KEY", "KIMI_API_KEY"], secret: true, description: "Moonshot AI API key for Kimi model requests." } },
  ollama: { apiKey: { names: ["OLLAMA_API_KEY"], secret: true, description: "Ollama API key for a server that asks for one." }, url: { names: ["OLLAMA_URL"], description: "URL of the Ollama server, http://localhost:11434 when it is not set." } },
  openai: { apiKey: { names: ["OPENAI_API_KEY"], secret: true, description: "OpenAI API key for OpenAI model requests." } },
  openrouter: { apiKey: { names: ["OPENROUTER_API_KEY"], secret: true, description: "OpenRouter API key for model requests through OpenRouter." } },
  trustedrouter: { apiKey: { names: ["TRUSTEDROUTER_API_KEY"], secret: true, description: "TrustedRouter API key for model requests through TrustedRouter." } },
  typesafe: { apiKey: { names: ["TYPESAFE_API_KEY"], secret: true, description: "TypeSafe API key for Jev questions, such as the ask() of an Agent." }, model: { names: ["TYPESAFE_DEFAULT_MODEL"], description: "Jev model that answers ask(), jev-latest when it is not set." } },
  vercel: {
    apiKey: { names: ["AI_GATEWAY_API_KEY"], secret: true, description: "Vercel AI Gateway API key for model requests and Jev questions." },
    oidcToken: { names: ["VERCEL_OIDC_TOKEN"], secret: true, description: "Vercel OIDC token that Vercel AI Gateway accepts when no API key is set." },
  },
  zai: { apiKey: { names: ["ZAI_API_KEY"], secret: true, description: "Z.ai API key for GLM model requests." } },
}

/** A field of a preset, such as `apiKey`. */
export type AiGatewayEnvFieldName<_TPreset extends AiGatewayEnvPreset = AiGatewayEnvPreset> = string

const fields: Readonly<Record<string, Readonly<Record<string, AiGatewayEnvField>>>> = aiGatewayEnv

function nameParts(segment: string): string[] {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(part => part.toUpperCase())
}

/** The variables of one preset value in lookup order: `VITEHUB_<PRESET>_<FIELD>`, then the vendor names. */
export function aiGatewayEnvNames<TPreset extends AiGatewayEnvPreset>(preset: TPreset, field: AiGatewayEnvFieldName<TPreset>): string[] {
  const vendor = fields[preset]?.[field]?.names ?? []
  return [...new Set([["VITEHUB", ...nameParts(preset), ...nameParts(field)].join("_"), ...vendor])]
}

/** The vendor names of one preset value, for diagnostics. */
export function aiGatewayVendorNames<TPreset extends AiGatewayEnvPreset>(preset: TPreset, field: AiGatewayEnvFieldName<TPreset>): readonly string[] {
  return fields[preset]?.[field]?.names ?? []
}

/** One preset value from `context.env`, else from `process.env`. An empty variable counts as unset. */
export async function readAiGatewayEnv<TPreset extends AiGatewayEnvPreset>(
  context: AiGatewayContext,
  preset: TPreset,
  field: AiGatewayEnvFieldName<TPreset>,
): Promise<unknown> {
  if (context.env) return await context.env(preset, field)
  return aiGatewayEnvNames(preset, field)
    .map(name => globalThis.process?.env?.[name])
    .find(value => value !== undefined && value !== "")
}
