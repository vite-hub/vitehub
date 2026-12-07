import { spawn } from "node:child_process"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, posix } from "node:path"
import { Writable } from "node:stream"

import type { ChildProcess } from "node:child_process"

export type MachineEvent = { type: "stderr" | "stdout", data: string } | { type: "exit", exitCode: number }

export interface MachineProcess {
  child: ChildProcess
  events: MachineEvent[]
  exit: Promise<number>
  stdin?: WritableStream<Uint8Array>
  follow: (listener: (event: MachineEvent) => void) => void
  kill: (signal?: NodeJS.Signals) => void
}

export interface MachineCommand {
  cwd?: string | undefined
  env?: Readonly<Record<string, string | undefined>> | undefined
  stdin?: boolean | undefined
}

export class LocalMachine {
  private constructor(readonly root: string, private readonly roots: readonly string[]) {}

  static async create(roots: readonly string[]): Promise<LocalMachine> {
    const machine = new LocalMachine(await mkdtemp(join(tmpdir(), "vitehub-sandbox-conformance-")), roots)
    await machine.reset()
    return machine
  }

  path(path: string): string {
    const normalized = posix.normalize(path)
    return this.roots.some(root => normalized === root || normalized.startsWith(`${root}/`)) ? join(this.root, normalized) : normalized
  }

  rewrite(text: string): string {
    const roots = this.roots.join("|")
    return text.replace(new RegExp(`(^|[\\s'"=:])(${roots})(?=[/\\s'"]|$)`, "g"),
      (match: string, prefix: string, root: string, offset: number) => text.startsWith(`${this.root}/`, offset + prefix.length) ? match : `${prefix}${this.root}${root}`)
  }

  async reset(): Promise<void> {
    await Promise.all(this.roots.map(async root => await rm(this.path(root), { force: true, recursive: true })))
    await Promise.all(this.roots.map(async root => await mkdir(this.path(root), { recursive: true })))
  }

  async dispose(): Promise<void> {
    await rm(this.root, { force: true, recursive: true })
  }

  start(command: string, args: readonly string[], options: MachineCommand = {}): MachineProcess {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value
    }
    for (const [key, value] of Object.entries(options.env ?? {})) {
      if (value !== undefined) env[key] = this.rewrite(value)
    }
    const child = spawn(command, args.map(arg => this.rewrite(arg)), {
      cwd: this.path(options.cwd ?? this.roots[0] ?? "/"),
      env,
      detached: true,
      stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"],
    })
    const events: MachineEvent[] = []
    const listeners = new Set<(event: MachineEvent) => void>()
    const emit = (event: MachineEvent) => {
      events.push(event)
      for (const listener of listeners) listener(event)
    }
    child.stdout?.on("data", (chunk: Buffer) => emit({ type: "stdout", data: chunk.toString("utf8") }))
    child.stderr?.on("data", (chunk: Buffer) => emit({ type: "stderr", data: chunk.toString("utf8") }))
    const exit = new Promise<number>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", (code, signal) => {
        const exitCode = code ?? (signal ? 128 : 1)
        emit({ type: "exit", exitCode })
        resolve(exitCode)
      })
    })
    return {
      child,
      events,
      exit,
      ...(options.stdin && child.stdin ? { stdin: Writable.toWeb(child.stdin) } : {}),
      follow(listener) {
        for (const event of events) listener(event)
        listeners.add(listener)
      },
      kill(signal = "SIGTERM") {
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) process.kill(-child.pid, signal)
      },
    }
  }

  async run(command: string, options: MachineCommand & { input?: Uint8Array | undefined } = {}): Promise<{ exitCode: number, stderr: string, stdout: string }> {
    const process = this.start("sh", ["-c", command], { ...options, stdin: options.input !== undefined })
    if (options.input !== undefined) process.child.stdin?.end(options.input)
    const exitCode = await process.exit
    const output = (type: "stderr" | "stdout") => process.events.map(event => event.type === type ? event.data : "").join("")
    return { exitCode, stderr: output("stderr"), stdout: output("stdout") }
  }
}
