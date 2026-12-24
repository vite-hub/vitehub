import { describe, expect, it } from "vitest"
import { callDocsTool } from "../src/docs-mcp.ts"

const result = { content: [{ text: "pages", type: "text" }] }

function stream(body: string): typeof fetch {
  return async () => new Response(body, { headers: { "content-type": "text/event-stream" } })
}

function event(message: unknown): string {
  return `event: message\ndata: ${JSON.stringify(message)}\n\n`
}

describe("callDocsTool", () => {
  it("reads a JSON answer", async () => {
    const send: typeof fetch = async () => Response.json({ id: 1, jsonrpc: "2.0", result })
    expect(await callDocsTool("list-pages", {}, send)).toEqual({ ...result, isError: false })
  })

  it.each([
    ["reads a stream with one event", event({ id: 1, jsonrpc: "2.0", result })],
    [
      "reads the result after a progress notification",
      event({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1, progressToken: 1 } }) + event({ id: 1, jsonrpc: "2.0", result }),
    ],
    [
      "reads events separated by mixed line endings",
      event({ jsonrpc: "2.0", method: "notifications/progress" }).replace(/\n\n$/, "\n\r\n") + event({ id: 1, jsonrpc: "2.0", result }).replaceAll("\n", "\r"),
    ],
    ["discards an incomplete event after a complete answer", `${event({ id: 1, jsonrpc: "2.0", result })}data: {\n`],
    [
      "reads a result split across data lines, with CRLF and a priming event",
      `id: 0\r\ndata:\r\n\r\n: keep-alive\r\n\r\n${JSON.stringify({ id: 1, jsonrpc: "2.0", result }, null, 2).split("\n").map(line => `data:${line}`).join("\r\n")}\r\n\r\n`,
    ],
    [
      "ignores an answer to another request",
      event({ id: 2, jsonrpc: "2.0", result: { content: [{ text: "other", type: "text" }] } }) + event({ id: 1, jsonrpc: "2.0", result }),
    ],
  ])("%s", async (_name, body) => {
    expect(await callDocsTool("list-pages", {}, stream(body))).toEqual({ ...result, isError: false })
  })

  it.each([
    ["says so when the stream has only notifications", "list-pages", {}, event({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1, progressToken: 1 } }), "The docs server did not answer the request."],
    ["says so when an event is not JSON", "list-pages", {}, "data: {\n\n", "The docs server sent an answer that is not JSON-RPC."],
    ["returns the error of the matching answer", "get-page", { path: "/x" }, event({ error: { code: -32602, message: "Unknown page." }, id: 1, jsonrpc: "2.0" }), "Unknown page."],
  ])("%s", async (_name, tool, args, body, text) => {
    expect(await callDocsTool(tool, args, stream(body))).toEqual({
      content: [{ text, type: "text" }],
      isError: true,
    })
  })
})
