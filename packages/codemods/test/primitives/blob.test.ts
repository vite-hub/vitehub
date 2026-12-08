import { describe, expect, it } from "vitest"

import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

describe("primitives: blob", () => {
  it("renames the Blob error codes and lists the codes that split", () => {
    const code = [
      "export function status(error: { code: string }) {",
      "  if (error.code === \"BLOB_R0027\") return 404",
      "  if (error.code === \"BLOB_PUT_CONDITION_UNSUPPORTED\") return 501",
      "  if (error.code === \"BLOB_R0034\") return 400",
      "}",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/status.ts", code, renames)
    expect(planned?.after).toContain("error.code === \"BLOB_STORE_NOT_FOUND\"")
    expect(planned?.after).toContain("error.code === \"BLOB_OPERATION_UNSUPPORTED\"")
    expect(planned?.after).toContain("error.code === \"BLOB_R0034\"")
    expect(planned?.followUps).toEqual([{ line: 4, message: expect.stringContaining("`BLOB_PATHNAME_INVALID`, `BLOB_LIST_LIMIT_INVALID`") }])
  })

  it("lists the media helpers that left the Blob root and accepts the media subpath", () => {
    const code = [
      "import { blob, responsiveImage } from \"vite-hub/blob\"",
      "import { parseImageVariant } from \"vite-hub/blob/media\"",
      "export const sources = [blob, responsiveImage, parseImageVariant]",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/media.ts", code, renames)
    expect(planned?.followUps).toEqual([{ line: 1, message: expect.stringContaining("`responsiveImage` no longer exists in `vite-hub/blob`. Import it from `vite-hub/blob/media`.") }])
  })

  it("renames downloadTimeoutMs and turns the number into a string", () => {
    const code = [
      "import { hubBlob } from \"vite-hub/blob/vite\"",
      "export default [hubBlob({ driver: \"vercel\", downloadTimeoutMs: 5000 })]",
      "",
    ].join("\n")
    const planned = planRenames("vite.config.ts", code, renames)
    expect(planned?.after).toBe([
      "import { hubBlob } from \"vite-hub/blob/vite\"",
      "export default [hubBlob({ driver: \"vercel\", downloadTimeout: \"5s\" })]",
      "",
    ].join("\n"))
  })
})
