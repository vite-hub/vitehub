import { sandboxErrorDiagnostics } from "../error-diagnostics.ts"

import type { SandboxProcess, SandboxSession } from "../index.ts"

type Spawn = NonNullable<SandboxSession["spawn"]>

export async function readFileStream(spawn: Spawn, path: string): Promise<ReadableStream<Uint8Array>> {
  const process = await spawn("sh", ["-c", "exec base64 < \"$1\"", "sh", path])
  const stderr = new Response(process.stderr).text()
  const reader = process.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let rest = ""
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (!done) {
        const text = rest + value.replace(/\s/g, "")
        const end = text.length - text.length % 4
        rest = text.slice(end)
        if (end) controller.enqueue(decodeBase64(text.slice(0, end)))
        return
      }
      const failure = await exitFailure(process, stderr)
      if (failure) return controller.error(failure)
      if (rest) controller.enqueue(decodeBase64(rest))
      controller.close()
    },
    async cancel(reason) {
      await reader.cancel(reason)
      await process.kill()
    },
  })
}

export async function writeFileStream(spawn: Spawn, path: string, source: ReadableStream<Uint8Array>): Promise<void> {
  const process = await spawn("sh", ["-c", "exec base64 -d > \"$1\"", "sh", path], { stdin: true })
  const stderr = new Response(process.stderr).text()
  const stdout = new Response(process.stdout).arrayBuffer()
  if (!process.stdin) {
    await process.kill()
    throw sandboxErrorDiagnostics.SANDBOX_EXEC_STDIN_UNSUPPORTED()
  }
  await source.pipeThrough(base64Encoder()).pipeThrough(new TextEncoderStream()).pipeTo(process.stdin)
  await stdout
  const failure = await exitFailure(process, stderr)
  if (failure) throw failure
}

async function exitFailure(process: SandboxProcess, stderr: Promise<string>) {
  const { code } = await process.wait()
  return code === 0 ? undefined : new Error((await stderr).trim() || `base64 exited with code ${code}.`)
}

function base64Encoder() {
  let rest = new Uint8Array()
  return new TransformStream<Uint8Array, string>({
    transform(chunk, controller) {
      const bytes = rest.length ? concat(rest, chunk) : chunk
      const end = bytes.length - bytes.length % 3
      rest = bytes.slice(end)
      if (end) controller.enqueue(encodeBase64(bytes.subarray(0, end)))
    },
    flush(controller) {
      if (rest.length) controller.enqueue(encodeBase64(rest))
    },
  })
}

function concat(left: Uint8Array, right: Uint8Array) {
  const joined = new Uint8Array(left.length + right.length)
  joined.set(left)
  joined.set(right, left.length)
  return joined
}

export function encodeBase64(value: Uint8Array) {
  let binary = ""
  for (let offset = 0; offset < value.length; offset += 8192)
    binary += String.fromCharCode(...value.subarray(offset, offset + 8192))
  return btoa(binary)
}

export function decodeBase64(value: string) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0))
}
