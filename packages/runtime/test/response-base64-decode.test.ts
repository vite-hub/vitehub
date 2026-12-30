import { Buffer as NodeBuffer } from "node:buffer"
import { expect, it, vi } from "vitest"

import { deserializeResponse } from "../src/response.ts"
import { stubGlobal } from "./support/lifecycle.ts"
import { serializedResponseRecord } from "./support/runtime.ts"

const binaryRecord = (data: string) => serializedResponseRecord(data, { mediaType: "application/octet-stream", statusText: "OK" })

it.each([false, true])("restores binary response bodies with Buffer disabled: %s", async (disableBuffer) => {
  for (const length of [0, 1, 2, 3, 65_537]) {
    const bytes = NodeBuffer.alloc(length)
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 256
    const padded = bytes.toString("base64")
    for (const data of [padded, padded.replace(/=+$/, ""), ` \t${padded}\r\n`]) {
      if (disableBuffer) stubGlobal("Buffer", undefined)
      const response = deserializeResponse(binaryRecord(data))
      vi.unstubAllGlobals()
      expect(NodeBuffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true)
    }
  }
})

it.each([false, true])("rejects malformed Base64 before decoding with Buffer disabled: %s", (disableBuffer) => {
  if (disableBuffer) stubGlobal("Buffer", undefined)
  for (const data of ["AA!=", "__8=", "A", "YQ=", "A==="]) {
    expect(() => deserializeResponse(binaryRecord(data))).toThrow("Invalid serialized Response")
  }
})
