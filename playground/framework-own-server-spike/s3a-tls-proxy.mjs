// A TLS proxy as a host puts in front of a Node server. Usage: node s3a-tls-proxy.mjs <listen port> <upstream port> <key> <cert>
// It sends the upstream its own Host and the public one in X-Forwarded-Host and X-Forwarded-Proto.
import { readFileSync } from "node:fs"
import { request } from "node:http"
import { createServer } from "node:https"

const [port, upstream, key, cert] = process.argv.slice(2)
createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
  const headers = { ...req.headers, "host": `127.0.0.1:${upstream}`, "x-forwarded-host": req.headers.host, "x-forwarded-proto": "https", "x-forwarded-for": req.socket.remoteAddress }
  const out = request({ host: "127.0.0.1", port: upstream, method: req.method, path: req.url, headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers)
    answer.pipe(res)
  })
  out.on("error", () => res.writeHead(502).end())
  req.pipe(out)
}).listen(Number(port), "127.0.0.1")
