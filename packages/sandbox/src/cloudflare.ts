import * as v from "valibot";
import { listCommandFiles, statCommandFile } from "./internal/file-listing.ts";
import type { SandboxRuntime } from "./index.ts";
import type { ExecutionAuthority } from "@vite-hub/runtime";
import {
  openRemoteSandbox,
  remoteSandboxPlan,
  resolveRemoteEnvironment,
  snapshotStream,
} from "./internal/remote.ts";
import type { RuntimeProcess, RuntimeSession } from "./internal/session.ts";
import { writeCommandInput } from "./internal/command-input.ts";
import { shellQuote } from "@vite-hub/internal/shell-quote";
import {
  cloudflareControlPlaneTimeout,
  cloudflareExecTimeout,
  cloudflareReadTimeout,
  cloudflareStopTimeout,
  withCloudflareRequest,
} from "./internal/cloudflare-transport.ts";
import { markBuiltInSandboxRuntime } from "./internal/runtime.ts";
import { killOnAbort } from "./internal/abortable.ts";
import { sandboxErrorDiagnostics } from "./error-diagnostics.ts"
import { cloudflareSignalNumber, type CloudflareSandboxDurableObject } from "./internal/cloudflare-durable-object.ts";
import { decodeBase64, encodeBase64 } from "./internal/file-stream.ts";
import { stdinUnsupported } from "./internal/driver-capabilities.ts";
import {
  cloudflareInterceptedHttpsEnv,
  normalizeCloudflareNetworkPolicy,
  sandboxNetworkAuthority,
  type NormalizedSandboxNetworkPolicy,
  type SandboxNetworkPolicy,
} from "./internal/network-policy.ts";

export interface CloudflareSandboxOptions {
  cloudflare?: {
    keepAlive?: boolean;
    normalizeId?: boolean;
    sleepAfter?: number | string;
  };
  getSandbox?: (
    namespace: CloudflareDurableObjectNamespace,
    id: string,
    options?: CloudflareSandboxOptions["cloudflare"],
  ) => CloudflareSandboxStub;
  hostname?: string;
  namespace: CloudflareDurableObjectNamespace;
  /**
   * Outbound network of the Container. Default `"allow-all"`. The policy applies when the Container starts.
   * A Sandbox that runs with another policy restarts. Not available with a custom `getSandbox`.
   */
  networkPolicy?: SandboxNetworkPolicy;
  sandboxId?: string;
}

export interface CloudflareDurableObjectNamespace {
  get(id: unknown): unknown;
  idFromName(name: string): unknown;
}

export interface CloudflareSandboxStub {
  /** Stops the `exec` command started with this `id`, without stopping the Sandbox. */
  cancelExec(id: string): Promise<void>;
  deleteFile?(path: string): Promise<{ success: boolean } | void>;
  destroy(): Promise<void>;
  exec(
    command: string,
    options?: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      id?: string;
      stdin?: Uint8Array;
      timeout?: number;
    },
  ): Promise<{
    exitCode: number;
    stderr: string;
    stdout: string;
    success: boolean;
  }>;
  exists?(path: string): Promise<{ exists: boolean }>;
  exposePort?(port: number, options: { hostname: string; protocol?: "http" | "https" }): Promise<{ url: string }>;
  listFiles?(path: string, options?: { recursive?: boolean }): Promise<{
    files: Array<{
      absolutePath: string;
      name: string;
      size: number;
      type: "directory" | "file" | "other" | "symlink";
    }>;
  }>;
  mkdir?(path: string, options?: { recursive?: boolean }): Promise<{ success: boolean } | void>;
  moveFile?(source: string, destination: string): Promise<{ success: boolean } | void>;
  readFile(path: string, options?: { encoding?: string }): Promise<{
    content: string;
    success?: boolean;
  }>;
  startProcess?(
    command: string,
    options?: { cwd?: string; env?: Record<string, string>; stdin?: boolean },
  ): Promise<{
    getLogs(): Promise<{ stderr: string; stdout: string }>;
    id: string;
    kill(signal?: string): Promise<void>;
    /** Process input, when the stub was asked for it with `stdin: true`. */
    stdin?: WritableStream<Uint8Array>;
    waitForExit(): Promise<{ exitCode: number }>;
  }>;
  /** Server-sent events with the process's buffered output, then live output until it exits. */
  streamProcessLogs?(processId: string): Promise<ReadableStream<Uint8Array>>;
  writeFile(
    path: string,
    contents: string,
    options?: { encoding?: string },
  ): Promise<{ success: boolean } | void>;
}

const cloudflareExecutionAuthority = {
  credentials: "unknown",
  environment: "selected",
  filesystem: { access: "read-write", scope: "sandbox" },
  isolation: "container",
  network: "unknown",
  processes: "arbitrary",
} as const satisfies ExecutionAuthority;

export function createCloudflareRuntime(options: CloudflareSandboxOptions): SandboxRuntime {
  if (!options?.namespace)
    throw sandboxErrorDiagnostics.SANDBOX_R0020({ message: "[vitehub] The cloudflare Sandbox runtime requires a Durable Objects namespace." });
  const networkPolicy = normalizeCloudflareNetworkPolicy(options.networkPolicy);
  if (options.getSandbox && options.networkPolicy !== undefined)
    throw sandboxErrorDiagnostics.SANDBOX_NETWORK_POLICY_INVALID({ problem: "A custom getSandbox starts the Container, so ViteHub cannot apply networkPolicy." });
  const executionAuthority = options.getSandbox
    ? cloudflareExecutionAuthority
    : { ...cloudflareExecutionAuthority, network: sandboxNetworkAuthority(networkPolicy) };
  const commandEnv = typeof networkPolicy === "object" ? cloudflareInterceptedHttpsEnv : {};
  return markBuiltInSandboxRuntime({
    name: "cloudflare",
    async prepare(input) {
      return remoteSandboxPlan(input, { executionAuthority, runtime: "cloudflare" });
    },
    async open(input, openOptions) {
      const env = { ...commandEnv, ...await resolveRemoteEnvironment(input, {}) };
      const id = openOptions?.id ?? options.sandboxId ?? `vitehub-${crypto.randomUUID()}`;
      const stub = options.getSandbox
        ? options.getSandbox(options.namespace, id, options.cloudflare)
        : getCloudflareSandbox(options.namespace, id, options.cloudflare, networkPolicy);
      const runtimeSession = createCloudflareSession(id, stub, env, options.hostname, !options.getSandbox);
      return await openRemoteSandbox(input, runtimeSession, {
        executionAuthority: openOptions.executionAuthority,
        initialize: openOptions?.initialize,
        preserveHome: true,
        preserveWorkspace: !input.checkout,
        resume: openOptions.resume,
        runtime: "cloudflare",
        signal: openOptions?.signal,
      }, env);
    },
  });
}

export async function checkCloudflareSandbox(namespace: CloudflareDurableObjectNamespace, options: { sandboxId?: string; normalizeId?: boolean; signal?: AbortSignal } = {}): Promise<void> {
  const target = cloudflareSandboxTarget(namespace, options.sandboxId || "vitehub-check", options.normalizeId);
  await withCloudflareRequest("check", { idempotent: true, signal: options.signal, timeout: cloudflareControlPlaneTimeout }, async () => await target.check(Boolean(options.sandboxId)));
}

function cloudflareSandboxTarget(namespace: CloudflareDurableObjectNamespace, id: string, normalizeId?: boolean) {
  // SAFETY: the namespace binds the generated class, whose RPC methods implement CloudflareSandboxDurableObject.
  return namespace.get(namespace.idFromName(normalizeId ? id.toLowerCase() : id)) as CloudflareSandboxDurableObject;
}

function getCloudflareSandbox(
  namespace: CloudflareDurableObjectNamespace,
  id: string,
  options: CloudflareSandboxOptions["cloudflare"] = {},
  networkPolicy: NormalizedSandboxNetworkPolicy = "allow-all",
): CloudflareSandboxStub {
  const target = cloudflareSandboxTarget(namespace, id, options.normalizeId);
  let configured: Promise<void> | undefined;
  const ready = async () => {
    configured ??= target.configure({ keepAlive: options.keepAlive, networkPolicy, sleepAfter: options.sleepAfter })
      .catch((error: unknown) => {
        configured = undefined;
        throw error;
      });
    await configured;
  };
  return {
    cancelExec: async id => (await ready(), await target.cancelExec(id)),
    deleteFile: async path => (await ready(), await target.deleteFile(path)),
    destroy: async () => (await ready(), await target.destroy()),
    exec: async (command, execOptions) => (await ready(), await target.exec(command, execOptions)),
    exists: async path => (await ready(), await target.exists(path)),
    mkdir: async (path, mkdirOptions) => (await ready(), await target.mkdir(path, mkdirOptions)),
    moveFile: async (source, destination) => (await ready(), await target.moveFile(source, destination)),
    readFile: async (path, readOptions) => (await ready(), await target.readFile(path, readOptions)),
    startProcess: async (command, processOptions) => (await ready(), await target.startProcess(command, processOptions)),
    streamProcessLogs: async processId => (await ready(), await target.streamProcessLogs(processId)),
    writeFile: async (path, contents, writeOptions) => (await ready(), await target.writeFile(path, contents, writeOptions)),
  };
}

function createCloudflareSession(
  id: string,
  stub: CloudflareSandboxStub,
  baseEnv: Record<string, string>,
  hostname: string | undefined,
  builtIn: boolean,
): RuntimeSession {
  let destroyPromise: Promise<void> | undefined;
  const destroy = async () => {
    if (destroyPromise) return await destroyPromise;
    destroyPromise = withCloudflareRequest("destroy", { idempotent: true, timeout: cloudflareStopTimeout }, async () => await stub.destroy());
    try {
      await destroyPromise;
    } catch (error) {
      destroyPromise = undefined;
      throw error;
    }
  };
  const request = <T>(
    operation: string,
    { idempotent, signal, timeout = cloudflareControlPlaneTimeout }: { idempotent: boolean; signal?: AbortSignal; timeout?: number },
    run: () => Promise<T>,
  ) => withCloudflareRequest(operation, { idempotent, signal, timeout }, run);
  const run = async (options: Parameters<RuntimeSession["run"]>[0], idempotent = false, input?: Uint8Array) => {
    const timeout = options.timeout ?? cloudflareExecTimeout;
    const execId = crypto.randomUUID();
    const executions: Array<ReturnType<CloudflareSandboxStub["exec"]>> = [];
    try {
      const result = await abortable(
        request("exec", { idempotent, timeout }, async () => {
          const execution = stub.exec(options.command, {
            cwd: options.workingDirectory ?? "/workspace",
            env: { ...baseEnv, ...options.env },
            id: execId,
            ...(input === undefined ? {} : { stdin: input }),
            timeout,
          });
          executions.push(execution);
          return await execution;
        }),
        options.abortSignal,
        () => request("cancelExec", { idempotent: true, timeout: cloudflareStopTimeout }, async () => await stub.cancelExec(execId)),
      );
      return { exitCode: result.exitCode, stderr: result.stderr, stdout: result.stdout };
    } finally {
      if (options.abortSignal?.aborted) await Promise.allSettled(executions);
    }
  };
  const startProcess = async (options: Parameters<NonNullable<RuntimeSession["spawn"]>>[0]) => {
    options.abortSignal?.throwIfAborted();
    return await request("startProcess", { idempotent: false }, async () => await stub.startProcess!(options.command, {
      cwd: options.workingDirectory ?? "/workspace",
      env: { ...baseEnv, ...options.env },
      ...(options.stdin ? { stdin: true } : {}),
    }));
  };
  return {
    defaultWorkingDirectory: "/workspace",
    id,
    supportsListExclude: !stub.listFiles,
    async destroy() {
      await destroy();
    },
    async existsFile({ abortSignal, path }) {
      abortSignal?.throwIfAborted();
      if (stub.exists) return (await request("exists", { idempotent: true }, async () => await stub.exists!(path))).exists;
      return (await run({ abortSignal, command: `test -e ${shellQuote(path)}` }, true)).exitCode === 0;
    },
    ...(hostname && stub.exposePort
      ? {
          async getPortUrl({ port, protocol = "http" }: { port: number; protocol?: "http" | "https" | "ws" }) {
            const result = await request("exposePort", { idempotent: false }, async () => await stub.exposePort!(port, {
              hostname,
              protocol: protocol === "ws" ? "http" : protocol,
            }));
            return protocol === "ws" ? result.url.replace(/^http/, "ws") : result.url;
          },
        }
      : {}),
    async listFiles({ abortSignal, exclude, path, recursive }) {
      abortSignal?.throwIfAborted();
      if (stub.listFiles) {
        const result = await request("listFiles", { idempotent: true }, async () => await stub.listFiles!(path, { recursive }));
        return result.files
          .filter((file): file is typeof file & { type: "directory" | "file" | "symlink" } =>
            file.type === "directory" || file.type === "file" || file.type === "symlink"
          )
          .map((file) => ({ path: file.absolutePath, size: file.size, type: file.type }))
          .sort((left, right) => left.path.localeCompare(right.path));
      }
      return await listCommandFiles(options => run(options, true), { abortSignal, exclude, path, recursive }, result => sandboxErrorDiagnostics.SANDBOX_R0029({ message: result.stderr }));
    },
    async makeDirectory({ abortSignal, path, recursive }) {
      abortSignal?.throwIfAborted();
      if (stub.mkdir) {
        const result = await request("mkdir", { idempotent: recursive === true }, async () => await stub.mkdir!(path, { recursive }));
        if (result && !result.success) throw sandboxErrorDiagnostics.SANDBOX_R0022({ message: `[vitehub] Cloudflare failed to create ${path}.` });
        return;
      }
      const result = await run({
        abortSignal,
        command: `mkdir ${recursive ? "-p " : ""}-- ${shellQuote(path)}`,
      });
      if (result.exitCode !== 0) throw sandboxErrorDiagnostics.SANDBOX_R0023({ message: result.stderr });
    },
    ...(stub.moveFile
      ? {
          async moveFile({ abortSignal, destination, source }: { abortSignal?: AbortSignal; destination: string; source: string }) {
            abortSignal?.throwIfAborted();
            const result = await request("moveFile", { idempotent: false }, async () => await stub.moveFile!(source, destination));
            if (result && !result.success) throw sandboxErrorDiagnostics.SANDBOX_R0024({ message: `[vitehub] Cloudflare failed to move ${source}.` });
          },
        }
      : undefined),
    async readBinaryFile({ abortSignal, path }) {
      abortSignal?.throwIfAborted();
      const result = await abortable(
        request("readFile", { idempotent: true, signal: abortSignal, timeout: cloudflareReadTimeout }, async () => await stub.readFile(path, { encoding: "base64" })),
        abortSignal,
      );
      if (result.success === false) {
        const exists = stub.exists
          ? (await abortable(
              request("exists", { idempotent: true, signal: abortSignal }, async () => await stub.exists!(path)),
              abortSignal,
            )).exists
          : false;
        if (!exists) return null;
        throw sandboxErrorDiagnostics.SANDBOX_R0025({ message: `[vitehub] Cloudflare failed to read ${path}.` });
      }
      return decodeBase64(result.content);
    },
    async removeFile({ abortSignal, path, recursive }) {
      abortSignal?.throwIfAborted();
      if (!recursive && stub.deleteFile) {
        const result = await request("deleteFile", { idempotent: true }, async () => await stub.deleteFile!(path));
        if (result && !result.success) throw sandboxErrorDiagnostics.SANDBOX_R0026({ message: `[vitehub] Cloudflare failed to remove ${path}.` });
        return;
      }
      const result = await run({
        abortSignal,
        command: recursive
          ? `rm -rf -- ${shellQuote(path)}`
          : `if test -d ${shellQuote(path)}; then rmdir -- ${shellQuote(path)}; else rm -f -- ${shellQuote(path)}; fi`,
      });
      if (result.exitCode !== 0) throw sandboxErrorDiagnostics.SANDBOX_R0027({ message: result.stderr });
    },
    run,
    async runWithInput(options, input) {
      if (builtIn) return await run(options, false, input);
      if (!stub.startProcess) throw stdinUnsupported("cloudflare", "The custom getSandbox stub has no startProcess() that exposes stdin.");
      const deadline = AbortSignal.timeout(options.timeout ?? cloudflareExecTimeout);
      const signal = options.abortSignal ? AbortSignal.any([options.abortSignal, deadline]) : deadline;
      signal.throwIfAborted();
      const starting = startProcess({ ...options, abortSignal: signal, stdin: true });
      try {
        const process = await abortable(starting, signal);
        signal.throwIfAborted();
        if (!process.stdin) throw stdinUnsupported("cloudflare", "The process of the custom getSandbox stub has no writable stdin.");
        const [result] = await abortable(Promise.all([
          process.waitForExit().then(async ({ exitCode }) => ({ ...await process.getLogs(), exitCode })),
          writeCommandInput(process.stdin, input),
        ]), signal);
        return result;
      } catch (error) {
        void starting.then(process => process.kill("KILL")).catch(() => undefined);
        throw error;
      }
    },
    ...(stub.startProcess
      ? {
          async spawn(commandOptions: Parameters<NonNullable<RuntimeSession["spawn"]>>[0]) {
            const process = await startProcess(commandOptions);
            const logs = stub.streamProcessLogs
              ? request("streamProcessLogs", { idempotent: true }, async () => await stub.streamProcessLogs!(process.id))
              : undefined;
            return killOnAbort(cloudflareProcess(process, logs, builtIn), commandOptions.abortSignal);
          },
        }
      : {}),
    async statFile({ abortSignal, path }) {
      abortSignal?.throwIfAborted();
      return await statCommandFile(
        options => run(options, true),
        { abortSignal, path },
        result => sandboxErrorDiagnostics.SANDBOX_R0029({ message: result.stderr }),
      );
    },
    async stop() {},
    async writeBinaryFile({ abortSignal, content, path }) {
      abortSignal?.throwIfAborted();
      const result = await request("writeFile", { idempotent: true }, async () => await stub.writeFile(path, encodeBase64(content), {
        encoding: "base64",
      }));
      if (result && !result.success) throw sandboxErrorDiagnostics.SANDBOX_R0028({ message: `[vitehub] Cloudflare failed to write ${path}.` });
    },
  };
}



function cloudflareProcess(
  process: Awaited<ReturnType<NonNullable<CloudflareSandboxStub["startProcess"]>>>,
  logs: Promise<ReadableStream<Uint8Array>> | undefined,
  builtIn: boolean,
): RuntimeProcess {
  const wait = process.waitForExit();
  const output = logs
    ? processLogStreams(logs)
    : exitedProcessLogs(wait.then(async () => await process.getLogs()));
  return {
    ...output,
    ...(process.stdin ? { stdin: process.stdin } : {}),
    async kill(signal?: string) {
      if (builtIn && cloudflareSignalNumber(signal) === undefined)
        throw sandboxErrorDiagnostics.SANDBOX_R0165({ runtime: "Cloudflare", signal: String(signal) });
      await process.kill(signal);
    },
    async wait() {
      return await wait;
    },
  };
}

function exitedProcessLogs(logs: Promise<{ stderr: string; stdout: string }>) {
  return {
    stderr: snapshotStream(async () => (await logs).stderr),
    stdout: snapshotStream(async () => (await logs).stdout),
  };
}

const cloudflareLogEventSchema = v.object({
  data: v.optional(v.string()),
  type: v.string(),
});

function processLogStreams(logs: Promise<ReadableStream<Uint8Array>>) {
  const bufferLimit = 1024 * 1024;
  const encoder = new TextEncoder();
  const open = new Map<"stderr" | "stdout", ReadableStreamDefaultController<Uint8Array>>();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await reader?.cancel().catch(() => undefined);
  };
  const stream = (name: "stderr" | "stdout") => new ReadableStream<Uint8Array>({
    cancel() {
      open.delete(name);
      if (open.size === 0) return stop();
    },
    start(controller) {
      open.set(name, controller);
    },
  }, new ByteLengthQueuingStrategy({ highWaterMark: bufferLimit }));
  const output = { stderr: stream("stderr"), stdout: stream("stdout") };
  const forward = (name: "stderr" | "stdout", data: string) => {
    const controller = open.get(name);
    if (!controller || data.length === 0) return;
    const chunk = new Uint8Array(Math.min(data.length * 3, controller.desiredSize ?? 0));
    const { read, written } = encoder.encodeInto(data, chunk);
    if (read < data.length) {
      controller.error(sandboxErrorDiagnostics.SANDBOX_R0159({ message: `Cloudflare ${name} exceeded the ${bufferLimit}-byte output buffer limit. Consume both streams concurrently or cancel unused output.` }));
      open.delete(name);
    } else {
      controller.enqueue(written === chunk.byteLength ? chunk : chunk.slice(0, written));
    }
  };
  void (async () => {
    try {
      reader = (await logs).getReader();
      if (stopped) return;
      const decoder = new TextDecoder();
      const sseDelimiter = /\r?\n\r?\n/g;
      let eventChunks: string[] = [];
      let tail = "";
      const processEvent = (event: string) => {
        const data = event.split(/\r?\n/)
          .filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (!data) return false;
        const raw: unknown = JSON.parse(data);
        const log = v.parse(cloudflareLogEventSchema, raw);
        if (log.type === "stdout" || log.type === "stderr") forward(log.type, log.data ?? "");
        else if (log.type === "exit") return true;
        else if (log.type === "error")
          throw sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_LOG_STREAM_FAILED({ detail: log.data ?? "unknown error" });
        return false;
      };
      while (open.size > 0) {
        const { done, value } = await reader.read();
        const decoded = done ? decoder.decode() : decoder.decode(value, { stream: true });
        if (decoded.length > 0) {
          const overlap = tail.length;
          const window = overlap > 0 ? tail + decoded : decoded;
          sseDelimiter.lastIndex = 0;
          let match = sseDelimiter.exec(window);
          if (!match) {
            eventChunks.push(decoded);
            tail = window.length > 3 ? window.slice(-3) : window;
          } else {
            let pos = 0;
            let first = true;
            while (match) {
              let event: string;
              if (first) {
                first = false;
                const prefix = eventChunks.length === 1 ? eventChunks[0]! : eventChunks.join("");
                event = match.index < overlap
                  ? prefix.slice(0, prefix.length - (overlap - match.index))
                  : prefix + window.slice(overlap, match.index);
                eventChunks = [];
              } else {
                event = window.slice(pos, match.index);
              }
              if (processEvent(event)) return;
              pos = match.index + match[0].length;
              match = sseDelimiter.exec(window);
            }
            const rest = window.slice(pos);
            if (rest.length > 0) {
              eventChunks.push(rest);
              tail = rest.length > 3 ? rest.slice(-3) : rest;
            } else {
              tail = "";
            }
          }
        }
        if (done) {
          if (eventChunks.length > 0) processEvent(eventChunks.length === 1 ? eventChunks[0]! : eventChunks.join(""));
          return;
        }
      }
    } catch (error) {
      for (const controller of open.values()) controller.error(error);
      open.clear();
    } finally {
      for (const controller of open.values()) controller.close();
      open.clear();
      await stop();
    }
  })();
  return output;
}

async function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
  abort?: () => Promise<void>,
) {
  if (!signal) return await operation;
  signal.throwIfAborted();
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      if (abort) void abort().catch(() => undefined).then(() => reject(signal.reason));
      else reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void operation.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (!signal.aborted) resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (!signal.aborted) reject(error);
      },
    );
  });
}
