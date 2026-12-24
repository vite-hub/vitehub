import { describe, expect, it } from "vitest"

import { lineageDigest, readDerivedFrom, staleDerivedFiles } from "../src/lineage.ts"

const encode = (text: string) => new TextEncoder().encode(text)
const english = encode("---\ntitle: Guide\n---\n\nInstall it.\n")
const digest = lineageDigest(english)

describe("lineage", () => {
  it("reads derivedFrom from Markdown frontmatter, YAML, and JSON", () => {
    expect(readDerivedFrom("docs/es/guide.md", encode(`---\ntitle: Guía\nderivedFrom:\n  path: docs/en/guide.md\n  digest: "${digest}"\n---\n\nInstálalo.\n`))).toEqual({ digest, path: "docs/en/guide.md" })
    expect(readDerivedFrom("docs/es/guide.md", encode(`---\nderivedFrom: { path: 'docs/en/guide.md', digest: ${digest} }\n---\n`))).toEqual({ digest, path: "docs/en/guide.md" })
    expect(readDerivedFrom("data/es.yaml", encode(`derivedFrom: { path: data/en.yaml, digest: ${digest} }\nname: Hola\n`))).toEqual({ digest, path: "data/en.yaml" })
    expect(readDerivedFrom("data/es.json", encode(JSON.stringify({ derivedFrom: { digest, path: "data/en.json" }, name: "Hola" })))).toEqual({ digest, path: "data/en.json" })
  })

  it("reads YAML with comments and multiline flow mappings", () => {
    const expected = { digest, path: "docs/en/guide.md" }
    expect(readDerivedFrom("docs/es/guide.md", encode(`---\nderivedFrom:\n  path: docs/en/guide.md # source\n  digest: ${digest} # bytes then\n---\n`))).toEqual(expected)
    expect(readDerivedFrom("docs/es/guide.md", encode(`---\nderivedFrom: { path: docs/en/guide.md, digest: ${digest} } # translated\n---\n`))).toEqual(expected)
    expect(readDerivedFrom("docs/es/guide.md", encode(`---\nderivedFrom: {\n  path: docs/en/guide.md,\n  digest: ${digest}\n}\n---\n`))).toEqual(expected)
    expect(readDerivedFrom("data/es.yml", encode(`# Spanish\nderivedFrom: { path: docs/en/guide.md, digest: ${digest} } # translated\n`))).toEqual(expected)
  })

  it("reads aliases but rejects duplicate keys and non-string YAML paths", () => {
    const source = `path: en.md, digest: ${digest}`
    expect(readDerivedFrom("es.yml", encode(`original: &source { ${source} }\nderivedFrom: *source`))).toEqual({ digest, path: "en.md" })
    expect(readDerivedFrom("es.yml", encode(`derivedFrom: { ${source}, path: fr.md }`))).toBeUndefined()
    expect(readDerivedFrom("es.yml", encode(`derivedFrom: { path: !!timestamp 2026-01-01, digest: ${digest} }`))).toBeUndefined()
  })

  it("reads derivedFrom only from Markdown, YAML, and JSON files", () => {
    const frontmatter = encode(`---\nderivedFrom: { path: docs/en/guide.md, digest: ${digest} }\n---\n`)
    for (const path of ["docs/es/guide.md", "docs/es/guide.markdown", "docs/es/guide.mdx", "docs/es/GUIDE.MD"]) expect(readDerivedFrom(path, frontmatter)).toEqual({ digest, path: "docs/en/guide.md" })
    for (const path of ["notes/es.txt", "notes/es", "styles/es.css"]) expect(readDerivedFrom(path, frontmatter)).toBeUndefined()
  })

  it("ignores files without derivedFrom, an incomplete one, a body line, and binary files", () => {
    expect(readDerivedFrom("docs/en/guide.md", english)).toBeUndefined()
    expect(readDerivedFrom("docs/es/guide.md", encode("---\nderivedFrom:\n  path: docs/en/guide.md\n---\n"))).toBeUndefined()
    expect(readDerivedFrom("docs/es/guide.md", encode(`# Guía\n\nderivedFrom: { path: docs/en/guide.md, digest: ${digest} }\n`))).toBeUndefined()
    expect(readDerivedFrom("data/es.json", encode("{ not json"))).toBeUndefined()
    expect(readDerivedFrom("media/logo.png", new Uint8Array([0, 255, 254]))).toBeUndefined()
  })

  it("compares each translation against the current source on every scan", () => {
    const updated = encode("Updated guide")
    const translation = (digest: string) => encode(JSON.stringify({ derivedFrom: { path: "en.md", digest } }))
    const files = new Map([
      ["en.md", english],
      ["es.json", translation(digest)],
      ["fr.json", translation(lineageDigest(updated))],
    ])

    expect(staleDerivedFiles(files).map(file => file.path)).toEqual(["fr.json"])
    files.set("en.md", updated)
    expect(staleDerivedFiles(files).map(file => file.path)).toEqual(["es.json"])
  })

  it("lists derived files whose source changed or is gone, with the digest of the source now", () => {
    const changed = encode("---\ntitle: Guide\n---\n\nInstall it with pnpm.\n")
    const derived = (source: string, sourceDigest: string) => encode(`---\nderivedFrom: { path: ${source}, digest: ${sourceDigest} } # translated\n---\n`)
    const files = new Map([
      ["docs/en/guide.md", changed],
      ["docs/en/intro.md", english],
      ["docs/es/guide.md", derived("docs/en/guide.md", digest)],
      ["docs/es/intro.md", derived("docs/en/intro.md", digest)],
      ["docs/es/old.md", derived("docs/en/old.md", digest)],
      ["notes/es.txt", derived("docs/en/old.md", digest)],
    ])

    expect(staleDerivedFiles(files)).toEqual([
      { derivedFrom: { digest, path: "docs/en/guide.md" }, path: "docs/es/guide.md", reason: "changed", sourceDigest: lineageDigest(changed) },
      { derivedFrom: { digest, path: "docs/en/old.md" }, path: "docs/es/old.md", reason: "missing" },
    ])
  })
})
