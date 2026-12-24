// @vitest-environment happy-dom
import { expect, it, vi } from "vitest"
import { consoleExportItem } from "../src/console/runtime/client/download"

it("omits editable drafts and starts a scrolled Logs snapshot at the first mounted row", async () => {
  document.body.innerHTML = `<main class="vitehub-console">
    <textarea>private-draft</textarea>
    <header data-export-omit><button aria-label="private-title">private-title</button></header>
    <p id="field-id-hint" data-export-omit>posts/private-title.json</p>
    <pre data-export-omit>private-live-body</pre>
    <pre>Saved source</pre>
    <h1 data-export-omit>private-title</h1>
    <nav aria-label="Outline" data-export-omit><button>private-heading</button></nav>
    <div contenteditable="true"><p>private-body<img alt="private-image"></p></div>
    <div contenteditable="false">Published</div>
    <section style="height: 300px; overflow: auto">
      <div data-virtual-list style="margin-top: 3000px; height: 9000px; width: 100%"><button>Event 101</button></div>
    </section>
  </main>`
  document.querySelector("section")!.scrollTop = 3240
  const save = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:console")
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
  try {
    await consoleExportItem.onSelect()
    const file = save.mock.calls[0]?.[0]
    if (!(file instanceof Blob)) throw new Error("Missing HTML download")
    const html = await file.text()
    expect.soft(html).not.toContain("private-")
    expect(html).toContain("Published")
    expect(html).toContain("Saved source")
    const copy = new DOMParser().parseFromString(html, "text/html")
    const wrapper = copy.querySelector("button")!.parentElement!
    expect(wrapper.textContent).toBe("Event 101")
    expect(wrapper.style.marginTop).toBe("")
    expect(wrapper.style.height).toBe("")
    expect(wrapper.style.width).toBe("100%")
    expect(document.querySelector("section div")?.getAttribute("style")).toContain("3000px")
  } finally {
    vi.restoreAllMocks()
    document.body.replaceChildren()
  }
})
