import { createHash } from "node:crypto"
import { createServer } from "node:http"
import { once } from "node:events"
import { inspect } from "node:util"

import { afterEach, describe, expect, it } from "vitest"

import { hostBrowserDriver } from "../src/internal/host-driver.ts"
import { cdpBrowser } from "../src/drivers/cdp.ts"

import type { IncomingHttpHeaders, Server } from "node:http"
import type { Duplex } from "node:stream"

const token = "fixture-token"
const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  }))
})

function frame(text: string): Buffer {
  const payload = Buffer.from(text)
  const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255])
  return Buffer.concat([header, payload])
}

function readFrame(data: Buffer): string | undefined {
  if ((data[0]! & 0x0f) === 0x8) return undefined
  let length = data[1]! & 0x7f
  let offset = 2
  if (length === 126) {
    length = data.readUInt16BE(2)
    offset = 4
  }
  const mask = data.subarray(offset, offset + 4)
  const body = Buffer.from(data.subarray(offset + 4, offset + 4 + length))
  for (let index = 0; index < body.length; index++) body[index] = body[index]! ^ mask[index % 4]!
  return body.toString()
}

async function startChromium() {
  const seen = { http: [] as IncomingHttpHeaders[], upgrade: [] as IncomingHttpHeaders[] }
  const server = createServer((request, response) => {
    seen.http.push(request.headers)
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end()
      return
    }
    const { port } = server.address() as { port: number }
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/abc` }))
  })
  server.on("upgrade", (request, socket: Duplex) => {
    seen.upgrade.push(request.headers)
    if (request.headers.authorization !== `Bearer ${token}`) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n")
      return
    }
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.on("data", (data: Buffer) => {
      const text = readFrame(data)
      if (text === undefined) return socket.end()
      const { id, method }: { id: number, method: string } = JSON.parse(text)
      const result = method === "Target.createBrowserContext" ? { browserContextId: "context-1" }
        : method === "Target.createTarget" ? { targetId: "target-1" }
          : method === "Target.getBrowserContexts" ? { browserContextIds: ["context-1"] }
            : {}
      socket.write(frame(JSON.stringify({ id, result })))
    })
    socket.on("error", () => {})
  })
  servers.push(server)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return { port: (server.address() as { port: number }).port, seen }
}

describe("BROWSER_CDP_TOKEN", () => {
  it.each(["http", "ws"])("does not disclose an invalid token on %s endpoints", async (protocol) => {
    const error = await Promise.resolve()
      .then(() => cdpBrowser({ token: `${token}\nsuffix`, url: `${protocol}://127.0.0.1:1` }).open())
      .catch((error: unknown) => error)

    expect(inspect(error)).not.toContain(token)
    expect(error).toMatchObject({ code: "BROWSER_CDP_TOKEN_INVALID" })
  })

  it("sends the token as a bearer header on a browser WebSocket URL", async () => {
    const { port, seen } = await startChromium()

    const session = await cdpBrowser({ token, url: `ws://127.0.0.1:${port}/devtools/browser/abc` }).open()
    await session.close()

    expect(seen.upgrade.map(headers => headers.authorization)).toEqual([`Bearer ${token}`])
  })

  it("sends the token on the version request and the WebSocket of a DevTools HTTP endpoint", async () => {
    const { port, seen } = await startChromium()

    const session = await cdpBrowser({ token, url: `http://127.0.0.1:${port}` }).open()
    await session.close()

    expect(seen.http.map(headers => headers.authorization)).toEqual([`Bearer ${token}`])
    expect(seen.upgrade.map(headers => headers.authorization)).toEqual([`Bearer ${token}`])
  })

  it("reads the token from BROWSER_CDP_TOKEN on a Node host", async () => {
    const { port, seen } = await startChromium()

    const driver = hostBrowserDriver("cdp", { BROWSER_CDP_TOKEN: ` ${token} `, BROWSER_CDP_URL: `ws://127.0.0.1:${port}/devtools/browser/abc` })
    const session = await driver.open()
    await session.close()

    expect(seen.upgrade.map(headers => headers.authorization)).toEqual([`Bearer ${token}`])
  })

  it("fails to connect when the browser requires a token and none is set", async () => {
    const { port, seen } = await startChromium()

    await expect(cdpBrowser({ url: `ws://127.0.0.1:${port}/devtools/browser/abc` }).open()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })

    expect(seen.upgrade.length).toBeGreaterThan(0)
    expect(seen.upgrade.every(headers => headers.authorization === undefined)).toBe(true)
  })
})
