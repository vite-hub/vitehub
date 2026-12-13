/**
 * The frame has an opaque origin. Only the bootstrap goes into HTML. A private port carries the module and data
 * into this document and only accepts a height or failure in return. A navigation cannot inherit the port.
 */
export function pluginDocument(nonce: string): string {
  return `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>body { margin: 0 } vitehub-section { display: block }</style>
<body><script nonce="${nonce}" type="module">
const { port1, port2 } = new MessageChannel()
parent.postMessage("${nonce}", "*", [port2])
const fail = () => port1.postMessage(-1)
addEventListener("error", fail)
addEventListener("unhandledrejection", fail)
let element
const state = {}
port1.onmessage = async ({ data: { script, ...props } }) => {
  Object.assign(element ?? state, props)
  if (!script) return
  const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }))
  try {
    customElements.define("vitehub-section", (await import(url)).default)
    element = Object.assign(document.createElement("vitehub-section"), state)
    document.body.append(element)
    new ResizeObserver(() => port1.postMessage(document.body.offsetHeight)).observe(document.body)
  } finally {
    URL.revokeObjectURL(url)
  }
}
</script>`
}
