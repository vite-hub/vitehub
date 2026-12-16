import { useState } from "#imports"

export function useDocsSearchOpen() {
  return useState("docs:search", () => false)
}
