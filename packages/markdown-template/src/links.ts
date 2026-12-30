import { characterEntitiesLegacy } from "character-entities-legacy"
import { createMarkdownParser } from "comark/core"
import security from "comark/plugins/security"
import { markdownTemplateErrorDiagnostics } from "./error-diagnostics.ts"

const legacyHtmlReferences = new Set(characterEntitiesLegacy)
const htmlEntityLike = /&(?:#|[A-Za-z][A-Za-z\d]*;)/
const fastSafeHttpUrl = /^https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?(?:[/?#][A-Za-z0-9._~:/?#@!$&'*+,;=%-]*)?$/
const fastSafeRootRelativeUrl = /^\/(?![/%])[A-Za-z0-9._~/@!$&'*+,;=%-]*(?:[?#][A-Za-z0-9._~:/?#@!$&'*+,;=%-]*)?$/
const fastSafeBareSegment = /^[A-Za-z0-9._~-]+$/

let linkValidator: ReturnType<typeof createMarkdownParser> | undefined

function getLinkValidator() {
  linkValidator ??= createMarkdownParser({ plugins: [security()] })
  return linkValidator
}

function isFastSafeLinkDestination(encoded: string): boolean {
  if (htmlEntityLike.test(encoded)) return false
  if (fastSafeHttpUrl.test(encoded)) return URL.canParse(encoded)
  return fastSafeRootRelativeUrl.test(encoded) || fastSafeBareSegment.test(encoded)
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 32 || code === 127) return true
  }
  return false
}

export async function safeLinkDestination(value: string, path: string, options: { decoded?: boolean } = {}): Promise<string> {
  const suffixIndex = value.search(/[?#]/)
  const scheme = value.match(/^([a-z][a-z\d+.-]*):/i)
  const hierarchical = !scheme
    || /^(?:file|ftp|https?|wss?)$/i.test(scheme[1]!)
  const hasPathBackslash = hierarchical
    && value.slice(0, suffixIndex < 0 ? undefined : suffixIndex).includes("\\")
  const hasHtmlReferencePrefix = !options.decoded && value.includes("&") && (/&#(?:\d+|x[\dA-F]+)/i.test(value)
    || [...value.matchAll(/&([A-Za-z][A-Za-z\d]*)(?=[^=A-Za-z\d]|$)/g)]
      .some(match => legacyHtmlReferences.has(match[1]!)))
  const hasBracketedAuthority = value.includes("[") && (/^(?:[a-z][a-z\d+.-]*:)?\/{2,}(?:[^/?#]*@)?\[/i.test(value)
    || /^(?:file|ftp|https?|wss?):\/*(?:[^/?#]*@)?\[/i.test(value))
  if (value.startsWith(" ") || value.endsWith(" ") || (value.includes("%") && /%(?![\dA-F]{2})/i.test(value)) || hasPathBackslash || hasHtmlReferencePrefix || hasBracketedAuthority || hasControlCharacter(value)) {
    throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_R0011({ message: `[vitehub] Markdown template link binding "{{ ${path} }}" must resolve to a safe destination.` })
  }
  let encoded: string
  try {
    encoded = encodeURI(value)
    encoded = encoded
      .replace(/%25([\dA-F]{2})/gi, "%$1")
      .replace(/[()]/g, character => `%${character.codePointAt(0)!.toString(16).toUpperCase()}`)
  }
  catch {
    throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_R0012({ message: `[vitehub] Markdown template link binding "{{ ${path} }}" must resolve to a safe destination.` })
  }

  if (isFastSafeLinkDestination(encoded)) return encoded

  const tree = await getLinkValidator()(`[link](<${encoded}>)`)
  const paragraph = tree.nodes[0]
  const link = Array.isArray(paragraph) && paragraph[0] === "p" ? paragraph[2] : undefined
  if (!link || !Array.isArray(link) || link[0] !== "a" || link[1].href !== encoded) {
    throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_R0013({ message: `[vitehub] Markdown template link binding "{{ ${path} }}" must resolve to a safe destination.` })
  }
  return encoded
}
