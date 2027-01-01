import { isNativeError } from "@vite-hub/runtime/internal/runtime-type";

import type {
  SandboxFileEntry,
  SandboxNetworkPolicy,
  SandboxProcess,
  SandboxResolvedToolchain,
  SandboxRuntimeOpenOptions,
  SandboxSession,
  SandboxSpawnOptions,
} from "../index.ts";
import { sandboxErrorDiagnostics } from "../error-diagnostics.ts"
import { sandboxErrors } from "../errors.ts";
import { writeCommandInput } from "./command-input.ts";
import { shellQuote } from "@vite-hub/internal/shell-quote";
import { stdinUnsupported } from "./driver-capabilities.ts";
import { isExcludedSandboxPath, normalizeExcludedSandboxPaths } from "./file-listing.ts";

export interface RuntimeProcess {
  readonly pid?: number;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly stdin?: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  kill(signal?: string): Promise<void>;
  wait(): Promise<{ exitCode: number }>;
}

export interface RuntimeSession {
  readonly defaultWorkingDirectory: string;
  readonly id: string;
  readonly inspectionConcurrency?: number;
  readonly ports?: readonly number[];
  readonly supportsListExclude?: boolean;
  readonly workspaceTarget?: string;
  destroy?(): Promise<void>;
  snapshot?(options: { expiration?: number }): Promise<string>;
  extend?(milliseconds: number): Promise<void>;
  setNetworkPolicy?(policy: SandboxNetworkPolicy): Promise<void>;
  existsFile(options: { abortSignal?: AbortSignal; path: string }): Promise<boolean>;
  getPortUrl?(options: {
    port: number;
    protocol?: "http" | "https" | "ws";
  }): Promise<string>;
  listFiles(options: {
    abortSignal?: AbortSignal;
    exclude?: readonly string[];
    path: string;
    recursive?: boolean;
  }): Promise<readonly SandboxFileEntry[]>;
  makeDirectory(options: {
    abortSignal?: AbortSignal;
    path: string;
    recursive?: boolean;
  }): Promise<void>;
  moveFile?(options: {
    abortSignal?: AbortSignal;
    destination: string;
    source: string;
  }): Promise<void>;
  readBinaryFile(options: {
    abortSignal?: AbortSignal;
    path: string;
  }): Promise<Uint8Array | null>;
  removeFile(options: {
    abortSignal?: AbortSignal;
    path: string;
    recursive?: boolean;
  }): Promise<void>;
  /** Without it, the session resolves the path with `realpath` through `run`. */
  resolveRealPath?(options: { abortSignal?: AbortSignal; path: string }): Promise<string>;
  run(options: RuntimeCommandOptions): Promise<{
    exitCode: number;
    stderr: string;
    stdout: string;
  }>;
  runWithInput?(options: RuntimeCommandOptions, input: Uint8Array): ReturnType<RuntimeSession["run"]>;
  spawn?(options: RuntimeCommandOptions): Promise<RuntimeProcess>;
  statFile?(options: {
    abortSignal?: AbortSignal;
    path: string;
  }): Promise<SandboxFileEntry | null>;
  stop(): Promise<void>;
  /** Set by the shared toolchain step before requirement checks. */
  toolchain?: SandboxResolvedToolchain;
  writeBinaryFile(options: {
    abortSignal?: AbortSignal;
    content: Uint8Array;
    path: string;
  }): Promise<void>;
}

async function listSessionFiles(
  runtime: RuntimeSession,
  path: string,
  options: { exclude?: readonly string[], recursive?: boolean, signal?: AbortSignal } = {},
) {
  const excluded = normalizeExcludedSandboxPaths(options.exclude);
  if (isExcludedSandboxPath(path, excluded)) return [];
  if (!options.recursive || !excluded.size || runtime.supportsListExclude) {
    const listed = await runtime.listFiles({
      abortSignal: options.signal,
      ...(excluded.size ? { exclude: [...excluded] } : {}),
      path,
      recursive: options.recursive,
    });
    return excluded.size
      ? listed.filter((entry) => !isExcludedSandboxPath(entry.path, excluded))
      : listed;
  }
  const concurrency = Math.max(1, runtime.inspectionConcurrency ?? 8);
  const entries: SandboxFileEntry[] = [];
  const queue = [path];
  let active = 0;
  let firstFailure: { error: unknown } | undefined;
  await new Promise<void>((resolve, reject) => {
    const pump = () => {
      if (firstFailure) {
        if (active === 0) reject(firstFailure.error);
        return;
      }
      while (active < concurrency && queue.length > 0) {
        const directory = queue.shift()!;
        if (isExcludedSandboxPath(directory, excluded)) continue;
        active++;
        Promise.resolve()
          .then(() => {
            options.signal?.throwIfAborted();
            return runtime.listFiles({
              abortSignal: options.signal,
              path: directory,
              recursive: false,
            });
          })
          .then(
            (batch) => {
              if (!firstFailure) {
                for (const entry of batch) {
                  if (isExcludedSandboxPath(entry.path, excluded)) continue;
                  entries.push(entry);
                  if (entry.type === "directory") queue.push(entry.path);
                }
              }
            },
            (error: unknown) => {
              firstFailure ??= { error };
            },
          )
          .finally(() => {
            active--;
            pump();
          });
      }
      if (active === 0) resolve();
    };
    pump();
  });
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

interface RuntimeCommandOptions {
  abortSignal?: AbortSignal;
  command: string;
  env?: Record<string, string>;
  timeout?: number;
  stdin?: boolean;
  workingDirectory?: string;
}

export function failureMessage(error: unknown): string {
  return isNativeError(error) ? error.message || error.name : String(error);
}

export function createSandboxSession(
  runtime: RuntimeSession,
  openOptions: SandboxRuntimeOpenOptions,
  cwd: string = runtime.defaultWorkingDirectory,
): SandboxSession {
  let closePromise: Promise<void> | undefined;
  let destroyPromise: Promise<void> | undefined;
  let closed = false;

  const assertOpen = () => {
    if (closed) throw sandboxErrorDiagnostics.SANDBOX_R0125({ message: "[vitehub] Sandbox session is closed." });
  };
  const operationSignal = (signal?: AbortSignal, timeout?: number) => {
    assertOpen();
    const signals = [openOptions.signal, signal].filter(
      (value): value is AbortSignal => value !== undefined,
    );
    if (timeout !== undefined) {
      if (!Number.isFinite(timeout) || timeout <= 0)
        throw sandboxErrorDiagnostics.SANDBOX_R0126({ message: "[vitehub] Sandbox command timeout must be a positive number." });
      signals.push(AbortSignal.timeout(timeout));
    }
    const combined = signals.length === 0
      ? undefined
      : signals.length === 1
        ? signals[0]
        : AbortSignal.any(signals);
    combined?.throwIfAborted();
    return combined;
  };

  const session: SandboxSession = {
    cwd,
    ...(runtime.workspaceTarget === undefined ? {} : { workspaceTarget: runtime.workspaceTarget }),
    executionAuthority: openOptions.executionAuthority,
    fs: {
      async exists(path, options) {
        return await runtime.existsFile({
          abortSignal: operationSignal(options?.signal),
          path,
        });
      },
      async list(path, options) {
        return await listSessionFiles(runtime, path, { ...options, signal: operationSignal(options?.signal) });
      },
      async mkdir(path, options) {
        await runtime.makeDirectory({
          abortSignal: operationSignal(options?.signal),
          path,
          recursive: options?.recursive,
        });
      },
      ...(runtime.moveFile
        ? {
            async rename(source: string, destination: string, options?: { signal?: AbortSignal }) {
              await runtime.moveFile!({
                abortSignal: operationSignal(options?.signal),
                destination,
                source,
              });
            },
          }
        : {}),
      async realpath(path, options) {
        const abortSignal = operationSignal(options?.signal);
        return runtime.resolveRealPath
          ? await runtime.resolveRealPath({ abortSignal, path })
          : await resolveRealPathWithShell(runtime.run.bind(runtime), path, { abortSignal, workingDirectory: cwd });
      },
      async readFile(path, options) {
        const contents = await runtime.readBinaryFile({
          abortSignal: operationSignal(options?.signal),
          path,
        });
        return contents === null ? null : new Uint8Array(contents);
      },
      async rm(path, options) {
        await runtime.removeFile({
          abortSignal: operationSignal(options?.signal),
          path,
          recursive: options?.recursive,
        });
      },
      ...(runtime.statFile
        ? {
            async stat(path: string, options?: { signal?: AbortSignal }) {
              return await runtime.statFile!({
                abortSignal: operationSignal(options?.signal),
                path,
              });
            },
          }
        : {}),
      async writeFile(path, contents, options) {
        await runtime.writeBinaryFile({
          abortSignal: operationSignal(options?.signal),
          content: contents,
          path,
        });
      },
    },
    id: runtime.id,
    get toolchain() {
      return runtime.toolchain;
    },
    ...(runtime.inspectionConcurrency === undefined
      ? {}
      : { inspectionConcurrency: runtime.inspectionConcurrency }),
    materializationConcurrency: Math.min(runtime.inspectionConcurrency ?? 8, 8),
    ...(runtime.getPortUrl
      ? {
          ports: {
            values: runtime.ports ?? [0],
            async expose(port: number, options?: { protocol?: "http" | "https" | "ws" }) {
              operationSignal();
              assertPort(port);
              return new URL(await runtime.getPortUrl!({ port, protocol: options?.protocol }));
            },
          },
        }
      : {}),
    ...(runtime.spawn
      ? {
          async spawn(command: string, args: readonly string[] = [], options?: SandboxSpawnOptions) {
            const process = await runtime.spawn!({
              abortSignal: operationSignal(options?.signal, options?.timeout),
              command: commandLine(command, args),
              env: options?.env ? { ...options.env } : undefined,
              stdin: options?.stdin,
              timeout: options?.timeout,
              workingDirectory: options?.cwd ?? cwd,
            });
            return adaptProcess(process);
          },
        }
      : {}),
    ...(runtime.extend ? { extend: runtime.extend.bind(runtime) } : {}),
    ...(runtime.setNetworkPolicy ? { setNetworkPolicy: runtime.setNetworkPolicy.bind(runtime) } : {}),
    ...(runtime.snapshot
      ? {
          async snapshot(options: { expiration?: number } = {}) {
            assertOpen();
            return await runtime.snapshot!(options);
          },
        }
      : {}),
    async destroy() {
      closed = true;
      destroyPromise ??= runtime.destroy ? runtime.destroy() : runtime.stop();
      try {
        await destroyPromise;
      } catch (error) {
        destroyPromise = undefined;
        throw error;
      }
    },
    async close() {
      if (closePromise) return await closePromise;
      closed = true;
      closePromise = openOptions.resume || !runtime.destroy ? runtime.stop() : runtime.destroy();
      try {
        await closePromise;
      } catch (error) {
        closePromise = undefined;
        throw error;
      }
    },
    async exec(command, args = [], options) {
      const commandOptions = {
        abortSignal: operationSignal(options?.signal, options?.timeout),
        command: commandLine(command, args),
        env: options?.env ? { ...options.env } : undefined,
        timeout: options?.timeout,
        workingDirectory: options?.cwd ?? cwd,
      };
      const result = options?.stdin === undefined
        ? await runtime.run(commandOptions)
        : await runWithInput(options.stdin);
      return {
        code: result.exitCode,
        ok: result.exitCode === 0,
        stderr: result.stderr,
        stdout: result.stdout,
      };

      async function runWithInput(input: string | Uint8Array) {
        if (!runtime.runWithInput) throw stdinUnsupported("runtime", "The runtime cannot forward stdin to exec().");
        return await runtime.runWithInput(commandOptions, typeof input === "string" ? new TextEncoder().encode(input) : input);
      }
    },
  };
  return Object.freeze(session);
}

export async function resolveRealPathWithShell(
  run: RuntimeSession["run"],
  path: string,
  options: { abortSignal?: AbortSignal; workingDirectory?: string },
) {
  const quoted = shellQuote(path);
  const result = await run({
    ...options,
    command: `if [ -e ${quoted} ]; then realpath -- ${quoted} 2>/dev/null || readlink -f -- ${quoted}; else exit 3; fi`,
  });
  if (result.exitCode === 3) throw sandboxErrors.SANDBOX_FILE_NOT_FOUND({ path });
  if (result.exitCode !== 0)
    throw sandboxErrors.SANDBOX_FILE_FAILED({ cause: (result.stderr || result.stdout).trim(), operation: "realpath", path });
  return result.stdout.replace(/\r?\n$/, "");
}

export async function collectProcessWithInput(process: RuntimeProcess, input: Uint8Array) {
  try {
    if (!process.stdin) throw stdinUnsupported("custom", "The process has no writable stdin.");
    const [stdout, stderr, { exitCode }] = await Promise.all([
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
      process.wait(),
      writeCommandInput(process.stdin, input),
    ]);
    return { exitCode, stderr, stdout };
  } catch (error) {
    await process.kill("KILL").catch(() => undefined);
    throw error;
  }
}

function adaptProcess(process: RuntimeProcess): SandboxProcess {
  return {
    pid: process.pid,
    stderr: process.stderr,
    get stdin() {
      return process.stdin;
    },
    stdout: process.stdout,
    async kill(signal?: string) {
      await process.kill(signal);
    },
    async wait() {
      const result = await process.wait();
      return { code: result.exitCode };
    },
  };
}

function commandLine(command: string, args: readonly string[]) {
  if (!command || command.includes("\0"))
    throw sandboxErrorDiagnostics.SANDBOX_R0127({ message: "[vitehub] Sandbox commands must be non-empty and cannot contain NUL." });
  if (args.some((argument) => argument.includes("\0")))
    throw sandboxErrorDiagnostics.SANDBOX_R0128({ message: "[vitehub] Sandbox command arguments cannot contain NUL." });
  return args.length === 0
    ? command
    : [shellQuote(command), ...args.map(shellQuote)].join(" ");
}

function assertPort(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw sandboxErrorDiagnostics.SANDBOX_R0129({ message: "[vitehub] Sandbox ports must be integers between 1 and 65535." });
}
