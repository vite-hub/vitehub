// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import ConsoleMediaBrowser from "../src/console/runtime/components/console-media-browser.vue"
import { createConsoleMediaClient } from "../src/console/runtime/client/media-library"
import ConsoleSchemaForm from "../src/console/runtime/components/console-schema-form.vue"
import { expect, it, vi } from "vitest"
import { consoleExportItem } from "../src/console/runtime/client/download"

it("omits unmatched searches, MCP arguments and editable or read-only drafts and starts a scrolled Logs snapshot at the first mounted row", async () => {
  document.body.innerHTML = `<main class="vitehub-console">
    <section class="vitehub-markdown-editor"><div contenteditable="false"><p>private-local-markdown</p></div></section>
    <textarea>private-draft</textarea>
    <header data-export-omit><button aria-label="private-title">private-title</button></header>
    <p id="field-id-hint" data-export-omit>posts/private-title.json</p>
    <pre data-export-omit>private-live-body</pre>
    <div data-export-omit>No entries start with “private-prefix”</div>
    <span class="max-sm:hidden" style="display: inline-flex">Connected</span>
    <span class="sm:hidden" style="display: none">private-hidden</span>
    <pre>Saved source</pre>
    <h1 data-export-omit>private-title</h1>
    <nav aria-label="Outline" data-export-omit><button>private-heading</button></nav>
    <div contenteditable="true"><p>private-body<img alt="private-image"></p></div>
    <div contenteditable="false">Published</div>
    <section id="logs" style="height: 300px; overflow: auto">
      <div data-virtual-list style="margin-top: 3000px; height: 9000px; width: 100%"><button>Event 101</button></div>
    </section>
  </main>`
  const args = mount(ConsoleSchemaForm, {
    attachTo: document.querySelector("main")!,
    props: {
      optionalArguments: true,
      modelValue: { options: { name: "private-argument" } },
      schema: { type: "object", required: ["options"], properties: { options: { type: "object", properties: { name: { type: "string" } } } } },
    },
  })
  const client = createConsoleMediaClient("/_vitehub/api/media", "content")
  vi.spyOn(client, "list").mockResolvedValue({
    access: { manage: false, read: true, write: false },
    folder: "", folders: [], hasMore: false, items: [], served: null, store: "default",
  })
  const media = mount(ConsoleMediaBrowser, {
    attachTo: document.querySelector("main")!,
    props: { client, mode: "page", search: "private-filename" },
  })
  document.querySelector("#logs")!.scrollTop = 3240
  const save = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:console")
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
  try {
    await vi.waitFor(() => expect(media.text()).toContain("No file names match “private-filename”"))
    expect(args.text()).toContain("private-argument")
    await consoleExportItem.onSelect()
    const file = save.mock.calls[0]?.[0]
    if (!(file instanceof Blob)) throw new Error("Missing HTML download")
    const html = await file.text()
    expect.soft(html).not.toContain("private-")
    expect(html).toContain("Published")
    expect(html).toContain("Saved source")
    const copy = new DOMParser().parseFromString(html, "text/html")
    expect(copy.querySelector("span")?.style.getPropertyPriority("display")).toBe("important")
    const wrapper = copy.querySelector("button")!.parentElement!
    expect(wrapper.textContent).toBe("Event 101")
    expect(wrapper.style.marginTop).toBe("")
    expect(wrapper.style.height).toBe("")
    expect(wrapper.style.width).toBe("100%")
    expect(document.querySelector("[data-virtual-list]")?.getAttribute("style")).toContain("3000px")
  } finally {
    media.unmount()
    args.unmount()
    vi.restoreAllMocks()
    document.body.replaceChildren()
  }
})
