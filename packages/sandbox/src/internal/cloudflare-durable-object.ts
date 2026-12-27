import { sandboxErrorDiagnostics, withRetryable } from "../error-diagnostics.ts";
import { readCloudflareFailure } from "./cloudflare-failure.ts";
import { writeCommandInput } from "./command-input.ts";
import { decodeBase64, encodeBase64 } from "./file-stream.ts";
import { stdinUnsupported } from "./driver-capabilities.ts";

export interface CloudflareContainerExecProcess {
  readonly exitCode: Promise<number>;
  readonly stderr: ReadableStream<Uint8Array> | null;
  readonly stdin: WritableStream<Uint8Array> | null;
  readonly stdout: ReadableStream<Uint8Array> | null;
  kill(signal?: number): void;
  output(): Promise<{ exitCode: number; stderr: ArrayBuffer; stdout: ArrayBuffer }>;
}

/** The part of the Workers `Container` API this Durable Object uses. */
export interface CloudflareContainer {
  readonly running: boolean;
  destroy(error?: unknown): Promise<void>;
  exec(command: string[], options?: {
    cwd?: string;
    env?: Record<string, string>;
    signal?: AbortSignal;
    stderr?: "pipe" | "ignore" | "combined";
    stdin?: ReadableStream | "pipe";
    stdout?: "pipe" | "ignore";
  }): Promise<CloudflareContainerExecProcess>;
  /** Sends HTTP requests on port 80 to `target` through `handler`. Missing on Workers runtimes without outbound interception. */
  interceptOutboundHttp?(target: string, handler: unknown): Promise<void>;
  /** Decrypts HTTPS requests on port 443 to `target` and sends them through `handler`. */
  interceptOutboundHttps?(target: string, handler: unknown): Promise<void>;
  monitor?(): Promise<void>;
  setInactivityTimeout(durationMs: number | bigint): Promise<void>;
  start(options?: { enableInternet?: boolean; labels?: Record<string, string> }): void;
}

export interface CloudflareDurableObjectState {
  readonly container?: CloudflareContainer;
  /** The Worker's exported entrypoints. Needs compatibility date 2025-11-17 or later, or the `enable_ctx_exports` flag. */
  readonly exports?: Readonly<Record<string, unknown>>;
  readonly id: { toString(): string; readonly name?: string };
  readonly storage: {
    get<T>(key: string): Promise<T | undefined>;
    put(key: string, value: unknown): Promise<void>;
  };
}

/** The part of `@cloudflare/sandbox` `Files` this Durable Object uses. */
export interface CloudflareSandboxFiles {
  mkdir(path: string, options?: { cwd?: string; recursive?: boolean }): Promise<void>;
  readFile(path: string, options?: { cwd?: string }): Promise<Response>;
  remove(path: string, options?: { cwd?: string; force?: boolean; recursive?: boolean }): Promise<void>;
  rename(source: string, destination: string, options?: { cwd?: string }): Promise<void>;
  stat(path: string, options?: { cwd?: string }): Promise<unknown>;
  writeFile(path: string, content: Uint8Array, options?: { cwd?: string }): Promise<void>;
}

export interface CloudflareSandboxDurableObjectDependencies {
  DurableObject: abstract new (ctx: any, env: any) => object;
  Files: new (container: Pick<CloudflareContainer, "exec">) => CloudflareSandboxFiles;
  /** The name of the exported `WorkerEntrypoint` that sends allowed outbound requests on unchanged. */
  outboundEntrypoint?: string;
  SandboxFileError: { is(cause: unknown): cause is Error & { code: string } };
}

export interface CloudflareSandboxConfiguration {
  keepAlive?: boolean;
  /** Validated by the caller. Missing means `"allow-all"`, as for Containers that started before this option existed. */
  networkPolicy?: "allow-all" | "deny-all" | { allow: readonly string[] };
  sleepAfter?: number | string;
}

const configurationKey = "vitehub:configuration";
const defaultSleepAfter = 10 * 60_000;
const keepAliveTimeout = 6 * 60 * 60_000;
const fileOptions = { cwd: "/workspace" };
const maxBufferedOutput = 8 * 1024 * 1024;
const maxFinishedProcesses = 16;
const maxFinishedProcessBytes = 16 * 1024 * 1024;
const finishedProcessRetentionMs = 60_000;
const maxCancelledExecs = 1024;
const failedStartBlocksCallsFor = 30_000;
const coldStartReplyAfter = 10_000;
const startupStatusInterval = 250;
const signals: Record<string, number> = { ALRM: 14, HUP: 1, INT: 2, KILL: 9, QUIT: 3, TERM: 15, USR1: 10, USR2: 12 };

const timedExecShell = `
exec 3> >(cat)
stdoutPid=$!
exec 4> >(cat >&2 3>&-)
stderrPid=$!
/bin/bash -c "$1" >&3 2>&4 3>&- 4>&-
status=$?
exec 3>&- 4>&-
wait "$stdoutPid" "$stderrPid"
exit "$status"
`;

const processGroupShell = `
{ exec 5<&0; } 2>/dev/null || exec 5</dev/null
set -m
/bin/bash -c "$1" <&5 5<&- &
printf '%s' "$!" > "$2"
exec 2>/dev/null 5<&-
wait "$!"
status=$?
rm -f -- "$2"
exit "$status"
`;

const killProcessGroupShell = `
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do test -s "$2" && break; sleep 0.1; done
test -s "$2" || exit 0
kill -"$1" -- "-$(cat -- "$2")" 2>/dev/null || true
`;

type OutputEvent = { data: string; type: "stderr" | "stdout" } | { exitCode: number; type: "exit" } | { data: string; type: "error" };

interface OutputBuffer {
  chunks: string[];
  head: number;
  length: number;
}

const droppedEvent: OutputEvent = { data: "", type: "stdout" };

function materializeOutput(buffer: OutputBuffer): string {
  const count = buffer.chunks.length - buffer.head;
  if (count <= 0) return "";
  let text = count === 1
    ? buffer.chunks[buffer.head]!
    : (buffer.head === 0 ? buffer.chunks : buffer.chunks.slice(buffer.head)).join("");
  if (text.length > maxBufferedOutput) text = text.slice(-maxBufferedOutput);
  buffer.chunks = [text];
  buffer.head = 0;
  buffer.length = text.length;
  return text;
}

class SandboxProcessRecord {
  readonly completed: Promise<void>;
  readonly exited: Promise<number>;
  done = false;
  finished = false;
  streamed = false;
  #events: OutputEvent[] = [];
  #eventHead = 0;
  readonly #listeners = new Set<(event: OutputEvent) => void>();
  readonly #output: Record<"stderr" | "stdout", OutputBuffer> = {
    stderr: { chunks: [], head: 0, length: 0 },
    stdout: { chunks: [], head: 0, length: 0 },
  };
  #buffered = 0;

  constructor(readonly process: CloudflareContainerExecProcess) {
    const pumps = (["stdout", "stderr"] as const).map(type => this.#pump(type, process[type]));
    this.exited = process.exitCode;
    void this.exited.finally(() => { this.finished = true; }).catch(() => undefined);
    this.completed = Promise.allSettled(pumps)
      .then(async (results) => {
        for (const result of results) {
          if (result.status === "rejected") throw result.reason;
        }
        return { exitCode: await process.exitCode, type: "exit" as const };
      })
      .catch((error: unknown) => ({ data: error instanceof Error ? error.message : String(error), type: "error" as const }))
      .then((event) => {
        this.#emit(event);
        this.done = true;
        this.#listeners.clear();
      });
  }

  get retainedBytes() {
    return Math.min(this.#output.stdout.length, maxBufferedOutput)
      + Math.min(this.#output.stderr.length, maxBufferedOutput)
      + this.#buffered;
  }

  logs() {
    return {
      stderr: materializeOutput(this.#output.stderr),
      stdout: materializeOutput(this.#output.stdout),
    };
  }

  stream(): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let listener: ((event: OutputEvent) => void) | undefined;
    return new ReadableStream({
      type: "bytes",
      start: (controller) => {
        const send = (event: OutputEvent) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          if (event.type === "exit" || event.type === "error") controller.close();
        };
        for (let index = this.#eventHead; index < this.#events.length; index++)
          send(this.#events[index]!);
        if (this.done) return;
        listener = send;
        this.#listeners.add(listener);
      },
      cancel: () => {
        if (listener) this.#listeners.delete(listener);
      },
    });
  }

  async #pump(type: "stderr" | "stdout", stream: ReadableStream<Uint8Array> | null) {
    if (!stream) return;
    const decoder = new TextDecoder();
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
      const data = decoder.decode(chunk, { stream: true });
      if (data) this.#append(type, data);
    }
    const rest = decoder.decode();
    if (rest) this.#append(type, rest);
  }

  #append(type: "stderr" | "stdout", data: string) {
    const buffer = this.#output[type];
    if (data.length >= maxBufferedOutput) {
      const tail = data.length > maxBufferedOutput ? data.slice(-maxBufferedOutput) : data;
      buffer.chunks = [tail];
      buffer.head = 0;
      buffer.length = tail.length;
    } else {
      buffer.chunks.push(data);
      buffer.length += data.length;
      while (buffer.head < buffer.chunks.length - 1 && buffer.length - buffer.chunks[buffer.head]!.length >= maxBufferedOutput) {
        buffer.length -= buffer.chunks[buffer.head]!.length;
        buffer.chunks[buffer.head] = "";
        buffer.head++;
      }
      if (buffer.head > 0 && buffer.head * 2 >= buffer.chunks.length) {
        buffer.chunks = buffer.chunks.slice(buffer.head);
        buffer.head = 0;
      }
    }
    this.#emit({ data, type });
  }

  #emit(event: OutputEvent) {
    this.#events.push(event);
    this.#buffered += "data" in event ? event.data.length : 0;
    while (this.#buffered > 2 * maxBufferedOutput && this.#events.length - this.#eventHead > 1) {
      const dropped = this.#events[this.#eventHead]!;
      this.#events[this.#eventHead] = droppedEvent;
      this.#eventHead++;
      this.#buffered -= "data" in dropped ? dropped.data.length : 0;
    }
    if (this.#eventHead > 0 && this.#eventHead * 2 >= this.#events.length) {
      this.#events = this.#events.slice(this.#eventHead);
      this.#eventHead = 0;
    }
    for (const listener of this.#listeners) listener(event);
  }
}

/** The RPC methods of the generated Sandbox Durable Object, matching `CloudflareSandboxStub`. */
export interface CloudflareSandboxDurableObject {
  check(includeStartFailure?: boolean): Promise<void>;
  configure(configuration: CloudflareSandboxConfiguration): Promise<void>;
  deleteFile(path: string): Promise<{ success: boolean }>;
  destroy(): Promise<void>;
  /** Stops the `exec` command started with this `id`. The Container and other commands keep running. */
  cancelExec(id: string): Promise<void>;
  exec(command: string, options?: CloudflareExecOptions): Promise<{
    exitCode: number;
    stderr: string;
    stdout: string;
    success: boolean;
  }>;
  exists(path: string): Promise<{ exists: boolean }>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<{ success: boolean }>;
  moveFile(source: string, destination: string): Promise<{ success: boolean }>;
  readFile(path: string, options?: { encoding?: string }): Promise<{ content: string; success: boolean }>;
  startProcess(command: string, options?: { cwd?: string; env?: Record<string, string>; stdin?: boolean }): Promise<{
    getLogs(): Promise<{ stderr: string; stdout: string }>;
    id: string;
    kill(signal?: string): Promise<void>;
    stdin?: WritableStream<Uint8Array>;
    waitForExit(): Promise<{ exitCode: number }>;
  }>;
  streamProcessLogs(processId: string): Promise<ReadableStream<Uint8Array>>;
  writeFile(path: string, contents: string, options?: { encoding?: string }): Promise<{ success: boolean }>;
}

export interface CloudflareExecOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Names the command for `cancelExec`. */
  id?: string;
  stdin?: Uint8Array;
  timeout?: number;
}

export interface CloudflareSandboxOutboundDependencies {
  WorkerEntrypoint: abstract new (ctx: any, env: any) => object;
}

/** What the Durable Object passes to each outbound intercept. */
export interface CloudflareSandboxOutboundProps {
  allow: readonly string[];
}

/**
 * The Worker entrypoint that receives the intercepted HTTP and HTTPS requests of a Sandbox Container.
 * Cloudflare picks an HTTPS intercept by TLS SNI, but the request URL comes from the Host header that the
 * Container sends. So the entrypoint checks the URL against the allowlist again before it fetches.
 */
export function createCloudflareSandboxOutbound(
  dependencies: CloudflareSandboxOutboundDependencies,
): new (ctx: { readonly props?: Partial<CloudflareSandboxOutboundProps> }, env: unknown) => { fetch(request: Request): Promise<Response> } {
  const { WorkerEntrypoint } = dependencies;
  return class ViteHubCloudflareSandboxOutbound extends WorkerEntrypoint {
    readonly #allow: readonly string[];

    constructor(ctx: { readonly props?: Partial<CloudflareSandboxOutboundProps> }, env: unknown) {
      super(ctx, env);
      this.#allow = ctx.props?.allow ?? [];
    }

    async fetch(request: Request) {
      const host = new URL(request.url).hostname;
      if (!allowsHost(this.#allow, host))
        return new Response(`[vitehub] ${host} is not in the Sandbox networkPolicy.\n`, { status: 403 });
      return await fetch(request);
    }
  };
}

/** Whether an allowlist entry matches the host. `*.example.com` matches subdomains only. */
export function allowsHost(allow: readonly string[], hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return allow.some(entry => entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : host === entry);
}

export function createCloudflareSandboxDurableObject(
  dependencies: CloudflareSandboxDurableObjectDependencies,
): new (ctx: CloudflareDurableObjectState, env: unknown) => CloudflareSandboxDurableObject {
  const { DurableObject, Files, outboundEntrypoint, SandboxFileError } = dependencies;
  const missing = (cause: unknown) => SandboxFileError.is(cause) && cause.code === "ENOENT";

  return class ViteHubCloudflareSandbox extends DurableObject implements CloudflareSandboxDurableObject {
    readonly #ctx: CloudflareDurableObjectState;
    readonly #processes = new Map<string, SandboxProcessRecord>();
    readonly #finishedProcesses = new Map<string, ReturnType<typeof setTimeout>>();
    readonly #execs = new Map<string, { process: CloudflareContainerExecProcess; timed: boolean }>();
    readonly #cancelled = new Set<string>();
    #configuration: Promise<CloudflareSandboxConfiguration> | undefined;
    #files: CloudflareSandboxFiles | undefined;
    #starting: Promise<void> | undefined;
    #startFailure: { error: Error; until: number } | undefined;
    #destroyCount = 0;

    constructor(ctx: CloudflareDurableObjectState, env: unknown) {
      super(ctx, env);
      this.#ctx = ctx;
    }

    /**
     * Stores the idle and network policy. The idle policy applies now when the Container runs, otherwise when it starts.
     * The network is fixed when the Container starts, so a running Container with another network policy stops.
     */
    async configure(configuration: CloudflareSandboxConfiguration) {
      const running = this.#ctx.container?.running === true;
      const previous = running ? await this.#readConfiguration() : undefined;
      this.#configuration = Promise.resolve(configuration);
      await this.#ctx.storage.put(configurationKey, configuration);
      if (!running) return;
      if (networkKey(previous?.networkPolicy) !== networkKey(configuration.networkPolicy)) await this.destroy();
      else await this.#applyIdlePolicy(configuration);
    }

    async destroy() {
      for (const timer of this.#finishedProcesses.values()) clearTimeout(timer);
      this.#finishedProcesses.clear();
      for (const record of this.#processes.values()) record.process.kill(signals.KILL);
      this.#processes.clear();
      this.#destroyCount++;
      if (this.#ctx.container?.running) await this.#ctx.container.destroy();
    }

    async check(includeStartFailure = true) {
      this.#container();
      if (includeStartFailure && this.#startFailure && Date.now() < this.#startFailure.until) throw this.#startFailure.error;
    }

    async cancelExec(id: string) {
      const exec = this.#execs.get(id);
      if (!exec) {
        this.#cancelled.add(id);
        if (this.#cancelled.size > maxCancelledExecs) this.#cancelled.delete(this.#cancelled.values().next().value!);
        return;
      }
      exec.process.kill(exec.timed ? signals.ALRM : signals.KILL);
    }

    async exec(command: string, options: CloudflareExecOptions = {}) {
      const container = await this.#running();
      if (options.id && this.#cancelled.delete(options.id)) throw new DOMException("Command was cancelled before it started.", "AbortError");
      let timedOut = false;
      const timer = options.timeout ? setTimeout(() => { timedOut = true; }, options.timeout) : undefined;
      try {
        const commandLine = ["/bin/bash", "-c", command];
        const process = await container.exec(options.timeout
          ? ["timeout", "--signal=KILL", `${options.timeout / 1000}s`, "/bin/bash", "-c", timedExecShell, "--", command]
          : commandLine, {
          ...execOptions(options),
          ...(options.stdin === undefined ? {} : { stdin: "pipe" as const }),
        });
        if (options.id) {
          this.#execs.set(options.id, { process, timed: Boolean(options.timeout) });
          if (this.#cancelled.delete(options.id)) await this.cancelExec(options.id);
        }
        let output: Awaited<ReturnType<CloudflareContainerExecProcess["output"]>>;
        try {
          if (options.stdin !== undefined && !process.stdin) throw stdinUnsupported("cloudflare", "The Container process has no writable stdin.");
          [output] = await Promise.all([
            process.output(),
            options.stdin === undefined ? undefined : writeCommandInput(process.stdin!, options.stdin),
          ]);
        } catch (error) {
          if (options.stdin !== undefined) process.kill(options.timeout ? signals.ALRM : signals.KILL);
          throw error;
        }
        if (timedOut) throw sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_COMMAND_TIMED_OUT({ timeout: options.timeout ?? 0 });
        const decoder = new TextDecoder();
        return {
          exitCode: output.exitCode,
          stderr: decoder.decode(output.stderr),
          stdout: decoder.decode(output.stdout),
          success: output.exitCode === 0,
        };
      } finally {
        clearTimeout(timer);
        if (options.id) this.#execs.delete(options.id);
      }
    }

    async deleteFile(path: string) {
      try {
        await (await this.#fileOperations()).remove(path, fileOptions);
      } catch (error) {
        if (!missing(error)) throw error;
      }
      return { success: true };
    }

    async exists(path: string) {
      try {
        await (await this.#fileOperations()).stat(path, fileOptions);
        return { exists: true };
      } catch (error) {
        if (missing(error)) return { exists: false };
        throw error;
      }
    }

    async mkdir(path: string, options: { recursive?: boolean } = {}) {
      await (await this.#fileOperations()).mkdir(path, { ...fileOptions, recursive: options.recursive });
      return { success: true };
    }

    async moveFile(source: string, destination: string) {
      await (await this.#fileOperations()).rename(source, destination, fileOptions);
      return { success: true };
    }

    async readFile(path: string, options: { encoding?: string } = {}) {
      let response: Response;
      try {
        response = await (await this.#fileOperations()).readFile(path, fileOptions);
      } catch (error) {
        if (missing(error)) return { content: "", success: false };
        throw error;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        content: options.encoding === "base64" ? encodeBase64(bytes) : new TextDecoder().decode(bytes),
        success: true,
      };
    }

    async writeFile(path: string, contents: string, options: { encoding?: string } = {}) {
      const bytes = options.encoding === "base64" ? decodeBase64(contents) : new TextEncoder().encode(contents);
      await (await this.#fileOperations()).writeFile(path, bytes, fileOptions);
      return { success: true };
    }

    async startProcess(command: string, options: { cwd?: string; env?: Record<string, string>; stdin?: boolean } = {}) {
      const container = await this.#running();
      const id = crypto.randomUUID();
      const groupFile = `/tmp/vitehub-process-${id}.pgid`;
      const process = await container.exec(["/bin/bash", "-c", processGroupShell, "--", command, groupFile], {
        ...execOptions(options),
        ...(options.stdin ? { stdin: "pipe" as const } : {}),
      });
      const record = new SandboxProcessRecord(process);
      this.#processes.set(id, record);
      void record.completed.then(() => {
        if (this.#processes.get(id) !== record) return;
        if (record.streamed) this.#deleteProcess(id);
        else this.#retainFinishedProcess(id);
      });
      const kill = async (signal?: string) => {
        const number = signalNumber(signal);
        if (record.finished) return;
        const killer = await container.exec(["/bin/bash", "-c", killProcessGroupShell, "--", String(number), groupFile], { stderr: "ignore", stdout: "ignore" });
        await killer.exitCode;
      };
      return {
        id,
        getLogs: async () => record.logs(),
        kill,
        ...(options.stdin && process.stdin ? { stdin: process.stdin } : {}),
        waitForExit: async () => ({ exitCode: await record.exited }),
      };
    }

    async streamProcessLogs(processId: string) {
      const record = this.#processes.get(processId);
      if (!record) throw sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_PROCESS_NOT_FOUND({ processId });
      record.streamed = true;
      const stream = record.stream();
      if (record.done) this.#deleteProcess(processId);
      return stream;
    }

    #deleteProcess(processId: string) {
      const timer = this.#finishedProcesses.get(processId);
      if (timer !== undefined) {
        clearTimeout(timer);
        this.#finishedProcesses.delete(processId);
      }
      this.#processes.delete(processId);
    }

    #retainFinishedProcess(processId: string) {
      const timer = setTimeout(() => this.#deleteProcess(processId), finishedProcessRetentionMs);
      if (typeof timer === "object" && "unref" in timer) timer.unref();
      this.#finishedProcesses.set(processId, timer);
      this.#pruneFinishedProcesses();
    }

    #pruneFinishedProcesses() {
      let retainedBytes = 0;
      for (const finishedId of this.#finishedProcesses.keys()) {
        retainedBytes += this.#processes.get(finishedId)?.retainedBytes ?? 0;
      }
      for (const finishedId of this.#finishedProcesses.keys()) {
        if (this.#finishedProcesses.size <= maxFinishedProcesses && retainedBytes <= maxFinishedProcessBytes) break;
        if (this.#finishedProcesses.size <= 1) break;
        retainedBytes -= this.#processes.get(finishedId)?.retainedBytes ?? 0;
        this.#deleteProcess(finishedId);
      }
    }

    #container() {
      const container = this.#ctx.container;
      if (!container) throw sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_CONTAINER_MISSING();
      return container;
    }

    async #running() {
      const container = this.#container();
      if (this.#startFailure && Date.now() < this.#startFailure.until) throw this.#startFailure.error;
      if (!this.#starting && !container.running) {
        this.#starting = this.#start(container).finally(() => { this.#starting = undefined; });
        this.#starting.catch(() => undefined);
      }
      if (this.#starting) await waitForStart(this.#starting);
      return container;
    }

    async #start(container: CloudflareContainer) {
      const destroyCount = this.#destroyCount;
      const checkNotDestroyed = () => {
        if (destroyCount !== this.#destroyCount) throw new DOMException("The Sandbox Container was destroyed during startup.", "AbortError");
      };
      const configuration = await this.#readConfiguration();
      checkNotDestroyed();
      const network = configuration.networkPolicy ?? "allow-all";
      const outbound = typeof network === "object" ? this.#outboundHandler(container, network.allow) : undefined;
      container.start({ enableInternet: network === "allow-all" });
      let startupError: unknown;
      try {
        if (typeof network === "object") {
          for (const host of network.allow) {
            await container.interceptOutboundHttp!(host, outbound);
            checkNotDestroyed();
            await container.interceptOutboundHttps!(host, outbound);
            checkNotDestroyed();
          }
        }
        await this.#applyIdlePolicy(configuration);
        if (await waitForContainerCommand(container, checkNotDestroyed)) return;
      } catch (error) {
        checkNotDestroyed();
        if (container.running) {
          if (typeof network === "object") await container.destroy().catch(() => undefined);
          throw error;
        }
        if (readCloudflareFailure(error).coldStart) throw error;
        startupError = error;
      }
      const cause = await stoppedContainerCause(container, startupError);
      checkNotDestroyed();
      const failure = readCloudflareFailure(cause);
      if (failure.coldStart) throw cause;
      const detail = cause === undefined ? "The Sandbox Container stopped before it ran a command." : failure.message;
      const diagnostic = withRetryable(sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED({ cause, detail }), false);
      this.#startFailure = { error: diagnostic, until: Date.now() + failedStartBlocksCallsFor };
      throw diagnostic;
    }

    #outboundHandler(container: CloudflareContainer, allow: readonly string[]) {
      const entrypoint = outboundEntrypoint ? this.#ctx.exports?.[outboundEntrypoint] : undefined;
      if (typeof entrypoint !== "function") throw new Error(`[vitehub] Cloudflare Sandbox networkPolicy { allow } needs the ${JSON.stringify(outboundEntrypoint ?? "SandboxOutbound")} entrypoint in ctx.exports. Set compatibility_date to 2025-11-17 or later, or add the enable_ctx_exports compatibility flag, and build the Worker with ViteHub.`);
      if (!container.interceptOutboundHttp || !container.interceptOutboundHttps) throw new Error("[vitehub] This Workers runtime cannot intercept Container traffic, so Cloudflare Sandbox networkPolicy { allow } is not available. Update Wrangler.");
      const props: CloudflareSandboxOutboundProps = { allow: [...allow] };
      // SAFETY: a ctx.exports entry for a WorkerEntrypoint is a function that binds props and returns its Fetcher.
      return (entrypoint as (options: { props: CloudflareSandboxOutboundProps }) => unknown)({ props });
    }

    async #fileOperations() {
      const container = await this.#running();
      this.#files ??= new Files(container);
      return this.#files;
    }

    async #readConfiguration() {
      if (!this.#configuration) {
        const reading: Promise<CloudflareSandboxConfiguration> = this.#ctx.storage.get<CloudflareSandboxConfiguration>(configurationKey).then(value => value ?? {}).catch((error: unknown) => {
          if (this.#configuration === reading) this.#configuration = undefined;
          throw error;
        });
        this.#configuration = reading;
      }
      return await this.#configuration;
    }

    async #applyIdlePolicy(configuration: CloudflareSandboxConfiguration) {
      await this.#container().setInactivityTimeout(
        configuration.keepAlive ? keepAliveTimeout : parseDuration(configuration.sleepAfter) ?? defaultSleepAfter,
      );
    }
  };
}

function networkKey(policy: CloudflareSandboxConfiguration["networkPolicy"]) {
  return JSON.stringify(policy ?? "allow-all");
}

function execOptions(options: { cwd?: string; env?: Record<string, string | undefined> }) {
  const env = Object.fromEntries(
    Object.entries(options.env ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
  return {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(Object.keys(env).length ? { env } : {}),
  };
}

/** Same units as @cloudflare/sandbox 0.12 `sleepAfter`: a number of seconds or `"30s"`, `"5m"`, `"1h"`. */
export function parseDuration(value: number | string | undefined) {
  if (value === undefined) return undefined;
  if (typeof value === "number") return value * 1000;
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/.exec(value.trim());
  if (!match) throw sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_SLEEP_AFTER_INVALID({ value: JSON.stringify(value) });
  const units = { h: 3_600_000, m: 60_000, ms: 1, s: 1000 } as const;
  return Number(match[1]) * units[(match[2] ?? "s") as keyof typeof units];
}

/** The number of a signal name such as `"SIGTERM"` or `"TERM"`, or of a number. Undefined when this Sandbox cannot send it. */
export function cloudflareSignalNumber(signal: string | undefined): number | undefined {
  if (!signal) return signals.TERM;
  if (/^\d+$/.test(signal)) return Number(signal);
  return signals[signal.toUpperCase().replace(/^SIG/, "")];
}

function signalNumber(signal: string | undefined) {
  const number = cloudflareSignalNumber(signal);
  if (number === undefined) throw sandboxErrorDiagnostics.SANDBOX_R0165({ runtime: "Cloudflare", signal: String(signal) });
  return number;
}



async function waitForStart(starting: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      starting,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("[vitehub] The Sandbox Container is starting. Retry in a moment.")), coldStartReplyAfter);
      }),
    ]);
  }
  finally {
    clearTimeout(timer);
  }
}

async function waitForContainerCommand(container: CloudflareContainer, checkNotDestroyed: () => void) {
  checkNotDestroyed();
  if (!container.running) return false;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    await Promise.race([
      (async () => {
        const process = await container.exec(["/bin/bash", "-c", "true"], { stderr: "ignore", stdout: "ignore" });
        await process.exitCode;
      })(),
      new Promise<void>((resolve, reject) => {
        timer = setInterval(() => {
          try {
            checkNotDestroyed();
            if (!container.running) resolve();
          } catch (error) {
            reject(error);
          }
        }, startupStatusInterval);
      }),
    ]);
    checkNotDestroyed();
    return container.running;
  } finally {
    clearInterval(timer);
  }
}

async function stoppedContainerCause(container: CloudflareContainer, fallback: unknown) {
  try {
    return await container.monitor?.().catch((cause: unknown) => cause) ?? fallback;
  } catch {
    return fallback;
  }
}
