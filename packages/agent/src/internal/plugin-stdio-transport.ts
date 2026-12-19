/*
 * Starts plugin processes and speaks MCP over their stdio (Agent Plugins specification 1.1.0, sections 7.2.1 and 9).
 *
 * A plugin process starts through a `SandboxSession` as `sh -c 'exec "$0" "$@"' <command> <args>`: the session runs
 * a command without arguments as shell text, and the wrapper keeps the command one word. The environment goes to the
 * session as an object, never as `NAME=value` words, so no name or value can be read as an option. It is the base
 * environment of the session, which the trusted-host driver builds from a short list of host variables and its own
 * `HOME`, then the configured `env`, then `PLUGIN_ROOT` and `PLUGIN_DATA`. Later values win. The session refuses an
 * `env` name that is not a portable variable name or that it reserves, such as `HOME` or `PWD`, which fails the start
 * of that process. The MCP transport writes one JSON-RPC message per line to stdin and reads one per line from stdout.
 * Standard error is drained and its end kept for the report when the process exits on its own.
 */
import type { MCPTransport } from "@ai-sdk/mcp"
import type { PluginDirectories, PluginRealpath } from "@vite-hub/internal/agent-plugins"
import type { SandboxProcess, SandboxSession } from "@vite-hub/sandbox"

import { commandTokenForm, resolveContainedPath, resolvePluginRelativePath } from "@vite-hub/internal/agent-plugins"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"

import { pluginDiagnostics } from "../plugin-diagnostics.ts"
import { createBoundedTextAccumulator } from "./bounded-text.ts"
import { shellQuote } from "./pull-request-checkout.ts"

export interface PluginProcessOptions {
  command: string
  args: readonly string[]
  cwd: string
  /** The configured environment, after placeholder expansion. */
  env?: Readonly<Record<string, string>>
  /** The link-resolved `PLUGIN_ROOT` and `PLUGIN_DATA`. */
  directories: PluginDirectories
}

/**
 * The command to start: a bare token as is, or the link-resolved path of a `./` token. `undefined` when a `./` token
 * leaves the plugin root, before or after links are resolved, or does not exist.
 */
export async function resolvePluginCommand(command: string, root: string, realpath: PluginRealpath): Promise<string | undefined> {
  if (commandTokenForm(command) !== "plugin-relative") return command
  const contained = resolvePluginRelativePath(command, root)
  if (!contained) return
  return await resolveContainedPath(contained, realpath).catch(() => undefined)
}

const encoder = new TextEncoder()

/** Start a plugin process with stdin open. */
export async function spawnPluginProcess(session: SandboxSession, options: PluginProcessOptions): Promise<SandboxProcess> {
  if (!session.spawn) throw pluginDiagnostics.AGENT_PLUGIN_SANDBOX_UNSUPPORTED({ problem: "cannot start processes" })
  const env = { ...options.env, PLUGIN_ROOT: options.directories.root, PLUGIN_DATA: options.directories.data }
  if (options.command.length > 0 && !options.command.startsWith("-")) {
    const command = `exec ${[options.command, ...options.args].map(shellQuote).join(" ")}`
    return await session.spawn(command, [], { cwd: options.cwd, env, stdin: true })
  }
  return await session.spawn("sh", ["-c", "exec \"$0\" \"$@\"", options.command, ...options.args], {
    cwd: options.cwd,
    env,
    stdin: true,
  })
}

export interface PluginStdioTransport extends MCPTransport {
  /** How the process ended when it was not closed by the client, with the end of its standard error. */
  readonly exit: string | undefined
}

/** An MCP transport over the stdio of a plugin process. The process starts on `start()` and is killed on `close()`. */
export function createPluginStdioTransport(session: SandboxSession, options: PluginProcessOptions): PluginStdioTransport {
  let child: SandboxProcess | undefined
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined
  let closing = false
  let exit: string | undefined
  const transport: PluginStdioTransport = {
    get exit() {
      return exit
    },
    async start() {
      const { validateJSONRPCMessage } = await import("@ai-sdk/mcp")
      child = await spawnPluginProcess(session, options)
      if (!child.stdin) {
        await child.kill("KILL")
        throw pluginDiagnostics.AGENT_PLUGIN_SANDBOX_UNSUPPORTED({ problem: "does not forward stdin" })
      }
      writer = child.stdin.getWriter()
      const stderr = createBoundedTextAccumulator(4096)
      const drained = drainText(child.stderr, text => stderr.append(text))
      const process = child
      void readLines(process.stdout, (line) => {
        try {
          transport.onmessage?.(validateJSONRPCMessage(JSON.parse(line)))
        }
        catch (error) {
          transport.onerror?.(toError(error))
        }
      })
        .then(async () => {
          const { code } = await process.wait()
          await drained
          if (!closing) exit = `the process exited with status ${code}${stderr.value().trim() ? `: ${stderr.value().trim()}` : ""}`
        })
        .catch((error: unknown) => transport.onerror?.(toError(error)))
        .finally(() => transport.onclose?.())
    },
    async send(message) {
      if (!writer || closing) throw pluginDiagnostics.AGENT_PLUGIN_MCP_PROCESS_STOPPED()
      await writer.write(encoder.encode(`${JSON.stringify(message)}\n`))
    },
    async close() {
      if (closing) return
      closing = true
      await writer?.close().catch(() => undefined)
      await child?.kill("TERM").catch(() => undefined)
    },
  }
  return transport
}

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  let buffer = ""
  await drainText(stream, (text) => {
    buffer += text
    let newline = buffer.indexOf("\n")
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line) onLine(line)
      newline = buffer.indexOf("\n")
    }
  })
  if (buffer.trim()) onLine(buffer.trim())
}

async function drainText(stream: ReadableStream<Uint8Array>, onText: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  for await (const chunk of stream) onText(decoder.decode(chunk, { stream: true }))
  onText(decoder.decode())
}

function toError(error: unknown): Error {
  return isNativeError(error) ? error : new Error(String(error))
}
