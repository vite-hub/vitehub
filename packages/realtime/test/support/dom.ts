import { parseHTML } from "linkedom"
import { onTestFinished, vi } from "vitest"

const emptyPage = "<!doctype html><html><body></body></html>"

export function stubDom(): void {
  const { document, window } = parseHTML(emptyPage)
  Object.defineProperty(document, "implementation", {
    value: { createHTMLDocument: () => parseHTML(emptyPage).document },
  })
  Object.defineProperty(document, "getSelection", {
    value: () => ({ addRange() {}, rangeCount: 0, removeAllRanges() {} }),
  })
  vi.stubGlobal("document", document)
  vi.stubGlobal("window", window)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
}
