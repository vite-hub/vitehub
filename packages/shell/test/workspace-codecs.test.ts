import { Buffer } from "node:buffer"
import { expect, it } from "vitest"

import { createWritableWorkspaceFs } from "../src/workspace/index.ts"
import { MemoryWorkspace } from "./workspace-test-utils.ts"

it("preserves UTF-16 code units in short Latin-1 and binary writes", async () => {
  const fs = createWritableWorkspaceFs(new MemoryWorkspace({}))
  const expected = Buffer.from("😀", "latin1")

  await fs.writeFile("/workspace/latin1.bin", "😀", "latin1")
  expect(Buffer.from(await fs.readFileBuffer("/workspace/latin1.bin")).equals(expected)).toBe(true)

  await fs.writeFile("/workspace/binary.bin", "😀", { encoding: "binary" })
  expect(Buffer.from(await fs.readFileBuffer("/workspace/binary.bin")).equals(expected)).toBe(true)
})

it("writes, appends, and reads UTF-16LE content", async () => {
  const fs = createWritableWorkspaceFs(new MemoryWorkspace({}))
  const expected = Buffer.from("ñ", "utf16le")

  await fs.writeFile("/workspace/utf16.bin", "ñ", "utf16le")
  expect(Buffer.from(await fs.readFileBuffer("/workspace/utf16.bin")).equals(expected)).toBe(true)
  expect(await fs.readFile("/workspace/utf16.bin", "utf16le")).toBe("ñ")

  await fs.appendFile("/workspace/utf16.bin", "😀", { encoding: "utf-16le" })
  expect(Buffer.from(await fs.readFileBuffer("/workspace/utf16.bin")).equals(Buffer.from("ñ😀", "utf16le"))).toBe(true)
  expect(await fs.readFile("/workspace/utf16.bin", { encoding: "ucs2" })).toBe("ñ😀")
})
