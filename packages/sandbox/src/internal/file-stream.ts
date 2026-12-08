
import type { SandboxProcess, SandboxSession } from "../index.ts"
import { stdinUnsupported } from "./driver-capabilities.ts"

type Spawn = NonNullable<SandboxSession["spawn"]>

export const fileChunkSize = 3 * 128 * 1024

const readChunk = `[ -r "$1" ] || { echo "cannot read $1" >&2; exit 1; }; dd if="$1" bs=${fileChunkSize} skip="$2" count=1 2>/dev/null | base64`

export function readFileStream(open: Pick<SandboxSession, "exec">, path: string): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const result = await open.exec("sh", ["-c", readChunk, "sh", path, String(index)])
      if (result.code !== 0) return controller.error(new Error(result.stderr.trim() || `base64 exited with code ${result.code}.`))
      const bytes = decodeBase64(result.stdout.replace(/\s/g, ""))
      index += 1
      if (bytes.length) controller.enqueue(bytes)
      if (bytes.length < fileChunkSize) controller.close()
    },
  }, { highWaterMark: 0 })
}

export async function writeFileStream(spawn: Spawn, path: string, source: ReadableStream<Uint8Array>): Promise<void> {
  const process = await spawn("sh", ["-c", "exec base64 -d > \"$1\"", "sh", path], { stdin: true })
  const stderr = new Response(process.stderr).text()
  const stdout = new Response(process.stdout).arrayBuffer()
  if (!process.stdin) {
    await process.kill()
    throw stdinUnsupported("custom", "The process that writes the file has no writable stdin.")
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
