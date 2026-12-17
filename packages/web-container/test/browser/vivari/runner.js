import { bootWebContainer, unpackArchive } from "../../../dist/index.js"
import { vivari } from "../../../dist/vivari.js"

const query = new URLSearchParams(location.search)
const log = []
window.vivariLog = log

async function readOutput(stream) {
  const reader = stream.getReader()
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) log.push(chunk.value)
}

try {
  const files = await unpackArchive(await fetch("/app.tar.gz"))
  const container = await bootWebContainer({
    runtime: vivari(query.has("dip") ? { documentIsolationPolicy: "isolate-and-require-corp" } : {}),
    coep: "require-corp",
    files,
    previewScript: "window.previewScriptRuns = (window.previewScriptRuns ?? 0) + 1",
  })
  if (query.has("no-cookies")) window.__vitehubVivariCookie = () => {}
  const run = await container.run(["node", query.has("crash") ? "crash.mjs" : "server.mjs"], { preview: true })
  void readOutput(run.output)
  const server = await run.previewReady
  document.querySelector("iframe").src = server.url
  window.vivariReady = server.url
}
catch (error) {
  window.vivariError = String(error)
}
