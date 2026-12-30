import { deflateRawSync } from "node:zlib"
import { describe, expect, it, vi } from "vitest"

import { decodePlaygroundDiff, decodePlaygroundLink, encodePlaygroundLink, isProjectPath, playgroundUrl, readPlaygroundHash, readZipFiles, workspacePageSlug } from "../src/playground.ts"

interface Entry { name: string, data: string, method?: number, mode?: number, flags?: number, crc?: number, rawData?: Uint8Array, declaredSize?: number }

const table = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (const byte of data) crc = table[(crc ^ byte) & 0xFF]! ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

function zip(entries: Entry[]): Uint8Array {
  const encoder = new TextEncoder()
  const local: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.name)
    const raw = encoder.encode(entry.data)
    const method = entry.method ?? 0
    const data = entry.rawData ?? (method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw)
    const header = new DataView(new ArrayBuffer(30))
    header.setUint32(0, 0x04034B50, true)
    header.setUint16(4, 20, true)
    header.setUint16(6, entry.flags ?? 0, true)
    header.setUint16(8, method, true)
    header.setUint32(14, entry.crc ?? crc32(raw), true)
    header.setUint32(18, data.length, true)
    header.setUint32(22, entry.declaredSize ?? raw.length, true)
    header.setUint16(26, name.length, true)
    local.push(new Uint8Array(header.buffer), name, data)
    const dir = new DataView(new ArrayBuffer(46))
    dir.setUint32(0, 0x02014B50, true)
    new Uint8Array(dir.buffer).set(new Uint8Array(header.buffer, 4, 26), 6)
    dir.setUint32(38, (entry.mode ?? 0o100644) << 16, true)
    dir.setUint32(42, offset, true)
    central.push(new Uint8Array(dir.buffer), name)
    offset += 30 + name.length + data.length
  }
  const size = central.reduce((total, part) => total + part.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054B50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  const parts = [...local, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let position = 0
  for (const part of parts) { out.set(part, position); position += part.length }
  return out
}

describe("playground share links", () => {
  const template = { id: "kv", files: { "a.ts": "one", "b.ts": "two" } }

  it("round-trips a change against a template", async () => {
    const files = { "a.ts": "changed", "c.ts": "new" }
    const code = await encodePlaygroundLink({ template: "kv", files }, template.files)
    expect(await decodePlaygroundLink(code, [template])).toEqual({ template: "kv", files })
    expect(await decodePlaygroundDiff(code)).toEqual({ template: "kv", files, deleted: ["b.ts"] })
  })

  it("refuses unsafe paths, malformed codes, and unknown templates", async () => {
    expect(await decodePlaygroundLink(await encodePlaygroundLink({ files: { "../x": "y" } }))).toBeUndefined()
    expect(await decodePlaygroundDiff("not a code")).toBeUndefined()
    expect(await decodePlaygroundLink(await encodePlaygroundLink({ template: "nope", files: {} }), [template])).toBeUndefined()
  })

  it("reads the hash and builds the url", () => {
    expect(readPlaygroundHash(playgroundUrl("/play", "abc").slice(5))).toBe("abc")
    expect(isProjectPath("a/b.ts")).toBe(true)
    expect(isProjectPath("a/../b")).toBe(false)
  })
})

describe("workspacePageSlug", () => {
  it("names a page", () => {
    expect(workspacePageSlug("/learn/First-KV")).toBe("learn-first-kv")
    expect(workspacePageSlug("/")).toBe("index")
  })
})

describe("readZipFiles", () => {
  it("reads stored and deflated files and skips folders", async () => {
    const files = await readZipFiles(zip([{ name: "p/", data: "" }, { name: "p/a.txt", data: "hello" }, { name: "p/b.txt", data: "x".repeat(500), method: 8 }]))
    const encoder = new TextEncoder()
    expect(files).toEqual({ "p/a.txt": encoder.encode("hello"), "p/b.txt": encoder.encode("x".repeat(500)) })
  })

  it.each([
    ["traversal", { name: "../evil", data: "x" }],
    ["absolute path", { name: "/evil", data: "x" }],
    ["backslash", { name: "a\\b", data: "x" }],
    ["symlink", { name: "link", data: "/etc/passwd", mode: 0o120777 }],
    ["encrypted", { name: "a", data: "x", flags: 1 }],
    ["bad checksum", { name: "a", data: "x", crc: 1 }],
  ] satisfies [string, Entry][])("refuses %s", async (_, entry) => {
    await expect(readZipFiles(zip([entry]))).rejects.toThrow()
  })

  it("refuses duplicates, too many files, too big files, and non zips", async () => {
    await expect(readZipFiles(zip([{ name: "a", data: "1" }, { name: "a", data: "2" }]))).rejects.toThrow("twice")
    await expect(readZipFiles(zip([{ name: "a", data: "1" }, { name: "b", data: "2" }]), { files: 1 })).rejects.toThrow("too many")
    await expect(readZipFiles(zip([{ name: "a", data: "x".repeat(100) }]), { fileBytes: 10 })).rejects.toThrow("too big")
    await expect(readZipFiles(zip([{ name: "a", data: "x".repeat(8) }, { name: "b", data: "y".repeat(8) }]), { totalBytes: 10 })).rejects.toThrow("too big")
    await expect(readZipFiles(new Uint8Array(10))).rejects.toThrow("not a zip")
  })

  it("inflates many deflated entries concurrently in order and rejects corrupt, bad-CRC, or oversized streams in both Node and Web paths", async () => {
    const encoder = new TextEncoder()
    const entries: Entry[] = [
      { name: "empty.txt", data: "", method: 8 },
      ...Array.from({ length: 40 }, (_, index) => ({
        name: `src/file-${String(index).padStart(2, "0")}.ts`,
        data: `export const n = ${index}\n${"a".repeat(200 + index)}`,
        method: 8,
      })),
      { name: "stored.txt", data: "plain", method: 0 },
    ]
    const archive = zip(entries)
    const paddedArchive = new Uint8Array(archive.length + 4)
    paddedArchive.set(archive, 2)
    const subarrayArchive = paddedArchive.subarray(2, 2 + archive.length)
    const expected = Object.fromEntries(entries.map(entry => [entry.name, encoder.encode(entry.data)]))

    const corruptDeflate = zip([{ name: "corrupt.txt", data: "hello", method: 8, rawData: Uint8Array.of(0xFF, 0xFF, 0xFF) }])
    const badCrcDeflate = zip([{ name: "bad-crc.txt", data: "hello world", method: 8, crc: 12345 }])
    const bombDeflate = zip([{ name: "bomb.txt", data: "x".repeat(200), method: 8, declaredSize: 10 }])
    const shortDeflate = zip([{ name: "short.txt", data: "hello", method: 8, declaredSize: 50 }])

    const runAssertions = async () => {
      const files = await readZipFiles(subarrayArchive)
      expect(Object.keys(files)).toEqual(Object.keys(expected))
      expect(files).toEqual(expected)
      await expect(readZipFiles(corruptDeflate)).rejects.toThrow(/damaged/)
      await expect(readZipFiles(badCrcDeflate)).rejects.toThrow(/checksum/)
      await expect(readZipFiles(bombDeflate)).rejects.toThrow(/too big/)
      await expect(readZipFiles(shortDeflate)).rejects.toThrow(/checksum/)
    }

    await runAssertions()

    const builtinSpy = vi.spyOn(process, "getBuiltinModule").mockReturnValue(undefined)
    try {
      await runAssertions()
    }
    finally {
      builtinSpy.mockRestore()
    }
  })
})
