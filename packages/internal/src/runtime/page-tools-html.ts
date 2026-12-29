import { viteHubPageToolsInlineScript, viteHubPageToolsInlineStart, viteHubPageToolsLoader, viteHubPageToolsMarker } from "./page-tools-shared.ts"

const encoder = new TextEncoder()
const policyNoncePattern = /'nonce-([\w+/=-]+)'/
const metaAttributePattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
const metaCspPattern = /content-security-policy/i
const scriptNoncePattern = / nonce="([\w+/=-]+)"/
const inlineNoncePattern = / nonce="[\w+/=-]+"/
const quotedAttributePattern = /"[^"]*"|'[^']*'/g
const markerPresentPattern = new RegExp(viteHubPageToolsMarker, "i")
const markerAttributePattern = new RegExp(`\\s${viteHubPageToolsMarker}(?=[\\s=/>])`, "i")
const commentEndPattern = /--!?>/g
const cdataEndPattern = /\]\]>/g
const rawTextEndPatterns = new Map<string, RegExp>([
  ["script", /<\/script(?=[\t\n\f\r />])/gi],
  ["style", /<\/style(?=[\t\n\f\r />])/gi],
  ["textarea", /<\/textarea(?=[\t\n\f\r />])/gi],
  ["title", /<\/title(?=[\t\n\f\r />])/gi],
  ["xmp", /<\/xmp(?=[\t\n\f\r />])/gi],
  ["iframe", /<\/iframe(?=[\t\n\f\r />])/gi],
  ["noembed", /<\/noembed(?=[\t\n\f\r />])/gi],
  ["noframes", /<\/noframes(?=[\t\n\f\r />])/gi],
  ["noscript", /<\/noscript(?=[\t\n\f\r />])/gi],
])

/** The effective script-element directive is shared by HTTP and HTML meta policies. */
export function scriptPolicyNonce(policy: string): string | undefined {
  const directives = policy.split(";").map(part => part.trim())
  const directive = ["script-src-elem", "script-src", "default-src"]
    .map(name => directives.find(part => part.toLowerCase().startsWith(`${name} `)))
    .find(Boolean)
  return directive ? policyNoncePattern.exec(directive)?.[1] : undefined
}

function metaNonce(token: string): string | undefined {
  if (!metaCspPattern.test(token)) return undefined
  const attributes = new Map<string, string>()
  for (const match of token.slice(5, -1).matchAll(metaAttributePattern)) {
    const name = match[1]!.toLowerCase()
    if (!attributes.has(name)) attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "")
  }
  return attributes.get("http-equiv")?.toLowerCase() === "content-security-policy" ? scriptPolicyNonce(attributes.get("content") ?? "") : undefined
}

function tagNonce(script: string): string | undefined {
  return scriptNoncePattern.exec(script.slice(0, script.indexOf(">")))?.[1]
}

function isGeneratedCheck(inline: string): boolean {
  const at = inline.indexOf("import(")
  if (at === -1) return false
  try {
    const path: unknown = JSON.parse(inline.slice(at + 7, -1))
    const nonce = tagNonce(inline)
    return typeof path === "string" && path.endsWith(viteHubPageToolsLoader)
      && viteHubPageToolsInlineScript(path.slice(0, -viteHubPageToolsLoader.length), nonce) === `${inline}</script>`
  }
  catch { return false }
}

function tagEnd(text: string, start: number): number {
  let index = start + 1
  const length = text.length
  while (index < length) {
    const code = text.charCodeAt(index)
    if (code === 62) return index + 1
    if (code === 34) {
      const close = text.indexOf('"', index + 1)
      if (close === -1) return -1
      index = close + 1
      continue
    }
    if (code === 39) {
      const close = text.indexOf("'", index + 1)
      if (close === -1) return -1
      index = close + 1
      continue
    }
    index++
  }
  return -1
}

function safeBoundary(text: string, index: number, min: number): number {
  if (index <= min) return min
  const code = text.charCodeAt(index - 1)
  return code >= 0xD800 && code <= 0xDBFF ? index - 1 : index
}

function isTagStartChar(code: number): boolean {
  const lower = code | 32
  return (lower >= 97 && lower <= 122) || code === 33 || code === 47 || code === 63
}

function isTagNameDelimiter(code: number): boolean {
  return code === 62 || code === 32 || code === 47 || code === 9 || code === 10 || code === 13 || code === 12
}

function matchTrackedTag(text: string, pos: number, finish: number): { closing: boolean, name: string } | undefined {
  const closing = text.charCodeAt(pos + 1) === 47
  const nameStart = pos + (closing ? 2 : 1)
  if (nameStart >= finish) return undefined
  const first = text.charCodeAt(nameStart) | 32
  if (first < 97 || first > 122) return undefined
  let nameEnd = nameStart + 1
  while (nameEnd < finish) {
    const code = text.charCodeAt(nameEnd)
    const lower = code | 32
    if ((lower >= 97 && lower <= 122) || (code >= 48 && code <= 57) || code === 58 || code === 45) nameEnd++
    else break
  }
  if (nameEnd >= finish || !isTagNameDelimiter(text.charCodeAt(nameEnd))) return undefined
  const length = nameEnd - nameStart
  if (closing) {
    if ((length !== 4 || first !== 98) && (length !== 8 || first !== 116)) return undefined
  }
  else {
    switch (length) {
      case 3: if (first !== 120) return undefined; break
      case 4: if (first !== 109) return undefined; break
      case 5: if (first !== 115 && first !== 116) return undefined; break
      case 6: if (first !== 115 && first !== 105) return undefined; break
      case 7: if (first !== 110) return undefined; break
      case 8: if (first !== 116 && first !== 110) return undefined; break
      case 9: if (first !== 112) return undefined; break
      default: return undefined
    }
  }
  return { closing, name: text.slice(nameStart, nameEnd).toLowerCase() }
}

function hasTrailingIncompleteUtf8(chunk: Uint8Array): boolean {
  const length = chunk.byteLength
  if (length === 0) return false
  const last = chunk[length - 1]!
  if (last < 0x80) return false
  let continuations = 0
  let index = length - 1
  while (index >= 0 && continuations < 3 && (chunk[index]! & 0xC0) === 0x80) {
    continuations++
    index--
  }
  if (index < 0) return true
  const lead = chunk[index]!
  const expected = lead >= 0xF0 ? 3 : lead >= 0xE0 ? 2 : lead >= 0xC0 ? 1 : 0
  return continuations < expected
}

/**
 * Scan HTML tokens across chunks; only active script elements can own the loader marker. `late` gives more markup for
 * the end of the body, with the nonce of the loader tag. It is called once, when the transform reaches `</body>` or the
 * end of the page, so it can give what became known while the page streamed.
 */
export function pageToolsHtmlTransform(loader: string, late?: (nonce: string | undefined) => string): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder()
  let loaderNonce = tagNonce(loader)
  let pending = ""
  let incompleteTag = false
  let opaqueEnd: RegExp | undefined
  let rawText = ""
  let inline = ""
  let templates = 0
  let present = false
  let done = false
  let decoderPending = false
  const ending = () => late?.(loaderNonce) ?? ""

  return new TransformStream({
    transform(chunk, controller) {
      if (!chunk.byteLength) return
      if (done && !pending && !decoderPending) {
        controller.enqueue(chunk)
        return
      }
      const decoded = decoder.decode(chunk, { stream: true })
      decoderPending = hasTrailingIncompleteUtf8(chunk)
      if (done) {
        const text = pending ? pending + decoded : decoded
        pending = ""
        if (text) controller.enqueue(encoder.encode(text))
        return
      }
      if (pending) pending += decoded
      else pending = decoded
      if (!pending) return
      if (incompleteTag && !decoded.includes(">")) return
      incompleteTag = false

      let pos = 0
      let emitStart = 0
      let out = ""
      const length = pending.length

      while (pos < length) {
        if (done) {
          pos = length
          break
        }
        if (opaqueEnd) {
          opaqueEnd.lastIndex = pos
          const end = opaqueEnd.exec(pending)
          if (!end) {
            pos = safeBoundary(pending, Math.max(pos, length - 3), pos)
            break
          }
          pos = end.index + end[0].length
          opaqueEnd = undefined
          continue
        }
        if (rawText) {
          if (rawText === "plaintext") {
            pos = length
            break
          }
          const pattern = rawTextEndPatterns.get(rawText)
          if (!pattern) {
            pos = length
            break
          }
          pattern.lastIndex = pos
          const end = pattern.exec(pending)
          const nextPos = end ? end.index : safeBoundary(pending, Math.max(pos, length - rawText.length - 3), pos)
          if (inline) {
            if (nextPos > pos) inline += pending.slice(pos, nextPos)
            pos = nextPos
            emitStart = nextPos
          }
          else {
            pos = nextPos
          }
          if (!end) break
          const finish = tagEnd(pending, pos)
          if (finish === -1) break
          if (inline) {
            if (isGeneratedCheck(inline)) {
              const nonce = tagNonce(inline)
              out += nonce && !loaderNonce ? loader.replace(` ${viteHubPageToolsMarker}`, ` nonce="${nonce}" ${viteHubPageToolsMarker}`) : loader
            }
            else {
              out += inline + pending.slice(pos, finish)
            }
            inline = ""
            present = true
            pos = finish
            emitStart = finish
          }
          else {
            pos = finish
          }
          rawText = ""
          continue
        }
        const start = pending.indexOf("<", pos)
        if (start === -1) {
          pos = length
          break
        }
        pos = start
        const remaining = length - pos
        if (remaining === 1) break
        const nextCode = pending.charCodeAt(pos + 1)
        if (nextCode === 33) {
          if (remaining <= 4 && "<!--".startsWith(pending.slice(pos))) break
          if (remaining <= 9 && "<![CDATA[".startsWith(pending.slice(pos))) break
          if (pending.startsWith("<!--", pos)) {
            opaqueEnd = commentEndPattern
            pos += 4
            continue
          }
          if (pending.startsWith("<![CDATA[", pos)) {
            opaqueEnd = cdataEndPattern
            pos += 9
            continue
          }
        }
        if (!isTagStartChar(nextCode)) {
          pos += 1
          continue
        }
        const finish = tagEnd(pending, pos)
        if (finish === -1) {
          incompleteTag = true
          break
        }
        const tracked = matchTrackedTag(pending, pos, finish)
        if (tracked) {
          const { closing, name } = tracked
          if (name === "template") {
            templates = Math.max(0, templates + (closing ? -1 : 1))
          }
          else if (name === "meta" && !closing && !templates && !loaderNonce) {
            const nonce = metaNonce(pending.slice(pos, finish))
            if (nonce) {
              loader = loader.replace(` ${viteHubPageToolsMarker}`, ` nonce="${nonce}" ${viteHubPageToolsMarker}`)
              loaderNonce = tagNonce(loader)
            }
          }
          else if (name === "body" && closing && !templates) {
            if (pos > emitStart) out += pending.slice(emitStart, pos)
            out += ending()
            if (!present) out += loader
            done = true
            emitStart = pos
          }
          else if (!closing && (name === "plaintext" || rawTextEndPatterns.has(name))) {
            rawText = name
            if (!templates && name === "script") {
              const token = pending.slice(pos, finish)
              if (token.includes(viteHubPageToolsMarker) && token.replace(inlineNoncePattern, "") === viteHubPageToolsInlineStart) {
                if (pos > emitStart) out += pending.slice(emitStart, pos)
                inline = token
                present = true
                pos = finish
                emitStart = finish
                continue
              }
              if (!present && markerPresentPattern.test(token)) {
                const attributes = token.replace(quotedAttributePattern, "")
                present = markerAttributePattern.test(attributes)
              }
            }
          }
        }
        pos = finish
      }

      const emitText = out
        ? (pos > emitStart ? out + pending.slice(emitStart, pos) : out)
        : (pos > emitStart ? (emitStart === 0 && pos === length ? pending : pending.slice(emitStart, pos)) : "")
      if (emitText) controller.enqueue(encoder.encode(emitText))
      pending = pos < length ? pending.slice(pos) : ""
    },
    flush(controller) {
      const rest = inline + pending + decoder.decode()
      const tail = rest + (done ? "" : ending()) + (done || present ? "" : loader)
      if (tail) controller.enqueue(encoder.encode(tail))
    },
  })
}
