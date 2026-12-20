import { createServer } from "node:http"

import { onTestFinished, vi } from "vitest"

import type { IncomingMessage, RequestListener, Server } from "node:http"

export async function startHttpServer(handler: RequestListener): Promise<{ server: Server, url: string }> {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Test server has no port.")
  return { server, url: `http://127.0.0.1:${address.port}` }
}

export async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

export function textStream(
  chunks: readonly string[],
  options: { cancel?: () => void | Promise<void>, close?: boolean } = {},
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    cancel: options.cancel,
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      if (options.close !== false) controller.close()
    },
  })
}

export function streamedResponse(chunks: readonly string[], init?: ResponseInit): Response {
  return new Response(textStream(chunks), init)
}

export function stubFetch<TArgs extends unknown[] = Parameters<typeof fetch>, TResult = ReturnType<typeof fetch>>(
  implementation?: (...args: TArgs) => TResult,
) {
  const fn = implementation ? vi.fn(implementation) : vi.fn<(...args: TArgs) => TResult>()
  vi.stubGlobal("fetch", fn)
  return fn
}
