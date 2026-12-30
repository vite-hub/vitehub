/*
 * Starts plugin processes and speaks MCP over their stdio (Agent Plugins specification 1.1.0, sections 7.2.1 and 9).
 *
 * Configured MCP environments are applied inside the trusted-host session. Node passes the environment separately
 * from the command and arguments, including keys that are not shell identifiers or that the sandbox reserves.
 * Drain standard error without copying it into reports.
 */
import type { MCPTransport } from "@ai-sdk/mcp"
import type { PluginDirectories, PluginRealpath } from "@vite-hub/internal/agent-plugins"
import type { SandboxProcess, SandboxSession } from "@vite-hub/sandbox"

import { commandTokenForm, resolveContainedPath, resolvePluginRelativePath } from "@vite-hub/internal/agent-plugins"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"

import { pluginDiagnostics } from "../plugin-diagnostics.ts"
import { shellQuote } from "@vite-hub/internal/shell-quote"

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
const launchWithEnvironment = `
const { spawn } = require("node:child_process")
const [config, command, ...args] = process.argv.slice(1)
const env = { ...process.env, ...JSON.parse(config) }
const child = spawn(command, args, { env, stdio: "inherit" })
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
child.on("error", () => process.exit(1))
child.on("exit", code => process.exit(code ?? 1))
`

/** Start a plugin process with stdin open. */
export async function spawnPluginProcess(session: SandboxSession, options: PluginProcessOptions): Promise<SandboxProcess> {
  if (!session.spawn) throw pluginDiagnostics.AGENT_PLUGIN_SANDBOX_UNSUPPORTED({ problem: "cannot start processes" })
  const env = { ...options.env, PLUGIN_ROOT: options.directories.root, PLUGIN_DATA: options.directories.data }
  if (options.env && Object.keys(options.env).length) {
    return await session.spawn(process.execPath, ["-e", launchWithEnvironment, "--", JSON.stringify(env), options.command, ...options.args], { cwd: options.cwd, stdin: true })
  }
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
      if (closing) {
        await child.kill("KILL")
        throw pluginDiagnostics.AGENT_PLUGIN_MCP_PROCESS_STOPPED()
      }
      if (!child.stdin) {
        await child.kill("KILL")
        throw pluginDiagnostics.AGENT_PLUGIN_SANDBOX_UNSUPPORTED({ problem: "does not forward stdin" })
      }
      writer = child.stdin.getWriter()
      const drained = drainText(child.stderr, () => undefined).catch((error: unknown) => transport.onerror?.(toError(error)))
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
          if (!closing) exit = `the process exited with status ${code}`
        })
        .catch((error: unknown) => {
          void process.kill("KILL").catch(() => undefined)
          transport.onerror?.(toError(error))
        })
        .finally(() => transport.onclose?.())
    },
    async send(message) {
      if (!writer || closing) throw pluginDiagnostics.AGENT_PLUGIN_MCP_PROCESS_STOPPED()
      await writer.write(encoder.encode(`${JSON.stringify(message)}\n`))
    },
    async close() {
      if (closing) return
      closing = true
      void writer?.close().catch(() => undefined)
      await child?.kill().catch(() => undefined)
    },
  }
  return transport
}

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  let buffer = ""
  await drainText(stream, (text) => {
    let start = 0
    while (start < text.length) {
      const newline = text.indexOf("\n", start)
      const end = newline === -1 ? text.length : newline
      if (buffer.length + end - start > 16 * 1024 * 1024) throw pluginDiagnostics.AGENT_PLUGIN_MCP_MESSAGE_TOO_LARGE()
      buffer += text.slice(start, end)
      if (newline === -1) return
      const line = buffer.trim()
      buffer = ""
      if (line) onLine(line)
      start = newline + 1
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
