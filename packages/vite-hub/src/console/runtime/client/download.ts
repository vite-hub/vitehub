/**
 * Console downloads stay in the browser. The HTML file holds only the rendered Console,
 * with its theme and styles, without the app shell, live links or form values.
 */
import { nextTick } from "vue"
import { closeConsoleSidebarDrawer } from "./sidebar"
import { useConsoleToast } from "./toast"

export function saveConsoleFile(name: string, type: string, parts: BlobPart[]): void {
  const url = URL.createObjectURL(new Blob(parts, { type }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function consoleStyles(): string {
  const rules = []
  for (const sheet of document.styleSheets) {
    if (sheet.disabled || (sheet.href && new URL(sheet.href).origin !== location.origin)) continue
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSImportRule || rule instanceof CSSFontFaceRule)) rules.push(rule.cssText)
    }
  }
  return rules.join("\n").replaceAll(/<\/style/gi, "<\\/style")
}

function copyElement(source: Element, copy: Document, display = getComputedStyle(source).display): Element {
  const element = copy.importNode(source, false)
  for (const name of element.getAttributeNames()) {
    if (name.startsWith("on") || /^(href|xlink:href|src|srcset|poster|action|formaction|value|contenteditable|autofocus)$/i.test(name)) element.removeAttribute(name)
  }
  if (element instanceof HTMLElement && [...source.classList].some(name => name === "hidden" || name.endsWith(":hidden"))) {
    element.style.setProperty("display", display, "important")
  }
  if (source instanceof HTMLImageElement && source.naturalWidth) {
    if (source.currentSrc.startsWith("data:image/")) element.setAttribute("src", source.currentSrc)
    else if (new URL(source.currentSrc).origin === location.origin) {
      const canvas = document.createElement("canvas")
      canvas.width = source.naturalWidth
      canvas.height = source.naturalHeight
      canvas.getContext("2d")?.drawImage(source, 0, 0)
      element.setAttribute("src", canvas.toDataURL())
    }
  }
  if (element.matches("button, input, textarea, select")) element.setAttribute("inert", "")
  if (source instanceof HTMLTextAreaElement || (source instanceof HTMLElement && source.isContentEditable)) return element
  if (element instanceof HTMLElement && source.hasAttribute("data-virtual-list")) {
    element.style.removeProperty("margin-top")
    element.style.removeProperty("height")
  }
  for (const child of source.childNodes) {
    if (child instanceof Text) element.append(child.data)
    if (!(child instanceof Element)) continue
    if (child.matches("script, style, link, meta, base, template, [data-export-omit], .vitehub-markdown-editor, iframe, object, embed, [hidden], input[type=hidden], input[type=password], noscript, animate, set")) continue
    const childDisplay = getComputedStyle(child).display
    if (childDisplay !== "none") element.append(copyElement(child, copy, childDisplay))
  }
  return element
}

function consoleHtml(): string {
  const copy = document.implementation.createHTMLDocument(document.title)
  copy.documentElement.lang = document.documentElement.lang
  copy.documentElement.classList.add(document.documentElement.classList.contains("dark") ? "dark" : "light")
  const encoding = copy.createElement("meta")
  encoding.setAttribute("charset", "utf-8")
  const policy = copy.createElement("meta")
  policy.httpEquiv = "Content-Security-Policy"
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
  const viewport = copy.createElement("meta")
  viewport.name = "viewport"
  viewport.content = "width=device-width, initial-scale=1"
  const style = copy.createElement("style")
  style.textContent = consoleStyles()
  copy.head.prepend(encoding, policy, viewport)
  copy.head.append(style)

  const root = copyElement(document.querySelector(".vitehub-console")!, copy)
  root.querySelector(".vitehub-sidebar:not([data-open])")?.removeAttribute("data-expanded")
  copy.body.append(root)
  return `<!doctype html>\n${copy.documentElement.outerHTML}`
}

export const consoleExportItem = {
  icon: "i-lucide-download",
  label: "Export HTML",
  async onSelect() {
    closeConsoleSidebarDrawer()
    await nextTick()
    try {
      saveConsoleFile("vitehub-console.html", "text/html;charset=utf-8", [consoleHtml()])
    }
    catch {
      useConsoleToast().error("Couldn’t export HTML. Try again.")
    }
  },
}
