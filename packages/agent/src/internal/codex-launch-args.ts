import { agentDiagnostics } from "../runtime-diagnostics.ts"

/** One Codex `-c key=value` override. `value` is a TOML value, such as `"text"` or `{ a = "b" }`. */
export function codexConfigArg(key: string, value: string): string {
  return `-c "${`${key}=${value}`.replace(/["\\$`]/g, "\\$&")}"`
}

const isolatedFeatures = new Set(["plugins", "remote_plugin", "apps", "browser_use", "computer_use", "image_generation"])

export function parseCodexArgs(input: string) {
  const tokens: string[] = []
  let token = ""
  let quoted = false
  let quote: "'" | '"' | undefined
  for (let index = 0; index < input.length; index++) {
    const part = input.charAt(index)
    const next = input[index + 1]
    if (part === "\\" && next !== undefined && (quote === '"' ? /["\\$`]/.test(next) : !quote && /[\s'"]/.test(next))) {
      token += next
      index++
      continue
    }
    if (quote) {
      if (part === quote) quote = undefined
      else token += part
    }
    else if (part === '"' || part === "'") { quote = part; quoted = true }
    else if (/[ \t\n\r\f\v]/.test(part)) {
      if (token || quoted) tokens.push(token)
      token = ""
      quoted = false
    }
    else token += part
  }
  if (token || quoted) tokens.push(token)
  return { tokens, quote }
}

/**
 * Keep caller arguments, then disable isolated features with config overrides for Codex version compatibility.
 * `plugins` keeps the plugins feature on for the plugins that `codexDriver({ plugins })` installs in the private Home.
 */
export function withCodexIsolation(launchArgs: string | undefined, options: { plugins?: boolean } = {}): string {
  const { tokens, quote } = parseCodexArgs(launchArgs ?? "")
  if (quote || launchArgs?.endsWith("\\") || tokens.includes("--") || tokens.some((arg, index) => {
    if (options.plugins) {
      const disabled = arg === "--disable" ? tokens[index + 1] : arg.startsWith("--disable=") ? arg.slice("--disable=".length) : undefined
      if (disabled === "plugins" || disabled === "hooks" || disabled === "codex_hooks") return true
      const config = arg === "-c" || arg === "--config" ? tokens[index + 1] : arg.replace(/^(?:-c=?|--config=)/, "")
      if (config && /^\s*plugins\s*[.=]/.test(config)) return true
      if (config && /^\s*features\.(?:plugins|hooks|codex_hooks)\s*=\s*false\s*(?:#.*)?$/.test(config)) return true
      if (config && /^\s*features\s*=\s*\{/.test(config) && /[{,]\s*["']?(?:plugins|hooks|codex_hooks)["']?\s*=\s*false\s*[,}]/.test(config)) return true
    }
    const feature = arg === "--enable" ? tokens[index + 1] : arg.startsWith("--enable=") ? arg.slice("--enable=".length) : undefined
    return feature !== undefined && isolatedFeatures.has(feature)
  })) throw agentDiagnostics.AGENT_CODEX_ISOLATION_LAUNCH_ARGS()
  const disabled = Array.from(isolatedFeatures).filter(feature => !(options.plugins && feature === "plugins"))
  return [launchArgs, ...disabled.map(feature => codexConfigArg(`features.${feature}`, "false")), codexConfigArg("skills.bundled.enabled", "false")].filter(Boolean).join(" ")
}

export function codexLaunchArgs(options: { reasoningEffort?: string, reasoningSummary?: string }): string | undefined {
  const values = [
    options.reasoningEffort && ["model_reasoning_effort", options.reasoningEffort],
    options.reasoningSummary && ["model_reasoning_summary", options.reasoningSummary],
  ].filter((value): value is [string, string] => Boolean(value))
  return values.length
    ? values.map(([key, value]) => codexConfigArg(key, JSON.stringify(value))).join(" ")
    : undefined
}

/**
 * Codex reads at most 32 KiB of AGENTS.md by default. Larger instructions stay
 * in AGENTS.md, so the launch command stays small and Codex keeps its limit.
 */
export const codexDeveloperInstructionsMaxBytes = 32 * 1024

/**
 * Codex renders `developer_instructions` before every message that contains
 * the cwd. AGENTS.md is rendered as `# AGENTS.md instructions for <cwd>`, so a
 * per-invocation cwd ends the shared prompt prefix before the instructions.
 */
export function codexDeveloperInstructionsArg(instructions: string): string {
  const value = JSON.stringify(instructions.replace(/\p{Surrogate}/gu, "�")).replaceAll("\u007F", "\\u007f")
  return codexConfigArg("developer_instructions", value)
}
