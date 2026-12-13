import { gzipSync } from "node:zlib"

import { describe, expect, it } from "vitest"

import { readTarGz } from "../src/providers/github/tar.ts"

const encoder = new TextEncoder()

function tarEntry(name: string, content: Uint8Array, type = "0"): Uint8Array {
  const header = new Uint8Array(512)
  header.set(encoder.encode(name), 0)
  header.set(encoder.encode("0000644\0"), 100)
  header.set(encoder.encode("0000000\0"), 108)
  header.set(encoder.encode("0000000\0"), 116)
  header.set(encoder.encode(`${content.byteLength.toString(8).padStart(11, "0")}\0`), 124)
  header.set(encoder.encode("00000000000\0"), 136)
  header.set(encoder.encode("        "), 148)
  header[156] = type.charCodeAt(0)
  let checksum = 0
  for (const byte of header) checksum += byte
  header.set(encoder.encode(`${checksum.toString(8).padStart(6, "0")}\0 `), 148)
  const padded = Math.ceil(content.byteLength / 512) * 512
  const out = new Uint8Array(512 + padded)
  out.set(header, 0)
  out.set(content, 512)
  return out
}

function buildArchive(entries: ReadonlyArray<{ content: Uint8Array, name: string }>): Uint8Array {
  const parts = entries.map(({ content, name }) => tarEntry(name, content))
  parts.push(new Uint8Array(1024))
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const tar = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    tar.set(part, offset)
    offset += part.byteLength
  }
  return gzipSync(tar)
}

describe("readTarGz()", () => {
  it("filters entries by wanted paths before copying payload bytes", () => {
    const archive = buildArchive([
      { content: encoder.encode("keep-a"), name: "repo-1/docs/a.md" },
      { content: new Uint8Array(32_768).fill(65), name: "repo-1/assets/skip.bin" },
      { content: encoder.encode("keep-b"), name: "repo-1/docs/b.md" },
    ])
    const wanted = new Set(["docs/a.md", "docs/b.md"])
    const files = readTarGz(archive, { include: path => wanted.has(path) })
    expect(files.map(file => [file.path, new TextDecoder().decode(file.content)])).toEqual([
      ["docs/a.md", "keep-a"],
      ["docs/b.md", "keep-b"],
    ])
  })

  it("still rejects truncated archives even when the truncated entry is skipped", () => {
    const header = tarEntry("repo-1/assets/skip.bin", new Uint8Array(2048).fill(1)).subarray(0, 1024)
    expect(() => readTarGz(gzipSync(header), { include: () => false })).toThrow(/malformed archive/)
  })
})
