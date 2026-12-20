import { gzipSync } from "node:zlib"

import { expect, it } from "vitest"

import { readTarGzip, tar, tarEntry } from "../src/tar.ts"

it.each(["-1000", "invalid", "7777777"])("rejects a tar entry with size %s", async (size) => {
  const bytes = tar([tarEntry("plugin.json", new Uint8Array())!])
  bytes.set(new TextEncoder().encode(size.padEnd(12, "\0")), 124)
  await expect(readTarGzip(new Uint8Array(gzipSync(bytes)))).rejects.toThrow("Invalid tar entry size.")
})
