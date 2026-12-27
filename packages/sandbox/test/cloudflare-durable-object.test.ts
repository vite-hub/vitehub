import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { join, posix } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";

import { createCloudflareRuntime } from "../src/cloudflare.ts";
import { resolveSandbox } from "../src/internal/resolve.ts";
import {
  allowsHost,
  createCloudflareSandboxDurableObject,
  createCloudflareSandboxOutbound,
  parseDuration,
  type CloudflareContainer,
  type CloudflareContainerExecProcess,
  type CloudflareSandboxFiles,
} from "../src/internal/cloudflare-durable-object.ts";
import { deferred } from "./support/fs.ts";
import { createDurableObjectSandbox, FakeDurableObject } from "./support/providers.ts";
import { openSession } from "./support/sandbox.ts";

afterEach(() => vi.useRealTimers());

function gnuTimeout() {
  for (const command of ["timeout", "gnutimeout", "gtimeout"]) {
    try {
      if (execFileSync(command, ["--version"], { encoding: "utf8" }).includes("GNU coreutils")) return command;
    } catch {}
  }
  throw new Error("Install GNU coreutils to test the Debian Sandbox image's process-group timeout.");
}

const signals = { SIGINT: 2, SIGKILL: 9, SIGTERM: 15 } as const;

function imageWithout(tool: string) {
  const bin = mkdtempSync(join(tmpdir(), "vitehub-image-"));
  for (const name of ["bash", "cat", "rm", "sleep"].filter(name => name !== tool))
    symlinkSync(execFileSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim(), join(bin, name));
  return bin;
}

function markedProcesses(mark: string) {
  return execFileSync("ps", ["-eo", "pid=,stat=,args="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map(line => line.trim().split(/\s+/))
    .filter(([, status, command, argument]) => command === "sleep" && argument === mark && !status!.startsWith("Z"));
}

class FileError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

interface Execution {
  command: string[];
  options: Parameters<CloudflareContainer["exec"]>[1];
  exit(code: number): void;
  stderr: ReadableStreamDefaultController<Uint8Array>;
  stdinText: Promise<string>;
  stdout: ReadableStreamDefaultController<Uint8Array>;
  signals: number[];
}

function fakeContainer() {
  const encoder = new TextEncoder();
  const executions: Execution[] = [];
  const timeouts: number[] = [];
  const container: CloudflareContainer & { destroyed: number; intercepts: Array<[string, string, unknown]>; starts: unknown[] } = {
    destroyed: 0,
    intercepts: [],
    running: false,
    starts: [],
    async interceptOutboundHttp(target, handler) {
      this.intercepts.push(["http", target, handler]);
    },
    async interceptOutboundHttps(target, handler) {
      this.intercepts.push(["https", target, handler]);
    },
    async destroy() {
      this.destroyed++;
      (this as { running: boolean }).running = false;
    },
    async exec(command, options) {
      let stdout!: ReadableStreamDefaultController<Uint8Array>;
      let stderr!: ReadableStreamDefaultController<Uint8Array>;
      let exit!: (code: number) => void;
      const exitCode = new Promise<number>(resolve => exit = resolve);
      const chunks: Uint8Array[] = [];
      let closeInput!: () => void;
      const inputClosed = new Promise<void>(resolve => closeInput = resolve);
      const stdin = options?.stdin === "pipe"
        ? new WritableStream<Uint8Array>({ write: chunk => void chunks.push(chunk), close: closeInput })
        : null;
      const execution: Execution = {
        command,
        exit(code) {
          stdout.close();
          stderr.close();
          exit(code);
        },
        options,
        signals: [],
        get stderr() { return stderr; },
        stdinText: inputClosed.then(() => Buffer.concat(chunks).toString()),
        get stdout() { return stdout; },
      };
      executions.push(execution);
      const process: CloudflareContainerExecProcess = {
        exitCode,
        stderr: new ReadableStream({ start: controller => void (stderr = controller) }),
        stdin,
        stdout: new ReadableStream({ start: controller => void (stdout = controller) }),
        kill: signal => void execution.signals.push(signal ?? 15),
        async output() {
          const read = async (stream: ReadableStream<Uint8Array>) => await new Response(stream).arrayBuffer();
          const [out, err] = [read(process.stdout!), read(process.stderr!)];
          return { exitCode: await exitCode, stderr: await err, stdout: await out };
        },
      };
      if (!command.includes("long-running")) {
        queueMicrotask(() => {
          stdout.enqueue(encoder.encode(`${options?.cwd}|${options?.env?.NAME ?? ""}|${command.join(" ")}`));
          stderr.enqueue(encoder.encode("warning\n"));
          execution.exit(0);
        });
      }
      return process;
    },
    async setInactivityTimeout(duration) {
      if (Number(duration) > 6 * 60 * 60_000) throw new RangeError("Inactivity timeout exceeds six hours");
      timeouts.push(Number(duration));
    },
    start(options) {
      this.starts.push(options);
      (this as { running: boolean }).running = true;
    },
  };
  return { container, executions, timeouts };
}

function fakeFiles() {
  const files = new Map<string, Uint8Array>();
  const directories = new Set(["/", "/workspace"]);
  const absolute = (path: string, options?: { cwd?: string }) => {
    if (!posix.isAbsolute(path) && !options?.cwd) throw new TypeError("cwd is required when path is relative");
    return posix.resolve(options?.cwd ?? "/", path);
  };
  class Files implements CloudflareSandboxFiles {
    async mkdir(path: string, options?: { cwd?: string }) {
      directories.add(absolute(path, options));
    }
    async readFile(path: string, options?: { cwd?: string }) {
      const content = files.get(absolute(path, options));
      if (!content) throw new FileError("ENOENT");
      return new Response(content);
    }
    async remove(path: string, options?: { cwd?: string }) {
      if (!files.delete(absolute(path, options))) throw new FileError("ENOENT");
    }
    async rename(source: string, destination: string, options?: { cwd?: string }) {
      source = absolute(source, options);
      destination = absolute(destination, options);
      files.set(destination, files.get(source)!);
      files.delete(source);
    }
    async stat(path: string, options?: { cwd?: string }) {
      path = absolute(path, options);
      if (!files.has(path) && !directories.has(path)) throw new FileError("ENOENT");
      return {};
    }
    async writeFile(path: string, content: Uint8Array, options?: { cwd?: string }) {
      files.set(absolute(path, options), content);
    }
  }
  return { Files, directories, files };
}

function groupKills(executions: Execution[]) {
  return executions
    .filter(execution => execution.command[2]?.includes("kill -"))
    .map(execution => execution.command.slice(-2));
}

function groupFile(execution: Execution) {
  return execution.command.at(-1);
}

const outbound = (options: { props: unknown }) => ({ fetcher: options.props });

function setup(
  cloudflare?: Parameters<typeof createCloudflareRuntime>[0]["cloudflare"],
  networkPolicy?: Parameters<typeof createCloudflareRuntime>[0]["networkPolicy"],
) {
  const { container, executions, timeouts } = fakeContainer();
  const { Files, files } = fakeFiles();
  const storage = new Map<string, unknown>();
  const Sandbox = createCloudflareSandboxDurableObject({
    DurableObject: FakeDurableObject,
    Files,
    outboundEntrypoint: "SandboxOutbound",
    SandboxFileError: { is: (cause): cause is FileError => cause instanceof FileError },
  });
  const names: string[] = [];
  const objects = new Map<string, InstanceType<typeof Sandbox>>();
  const namespace = {
    get(id: unknown) {
      const name = String(id);
      if (!objects.has(name)) {
        objects.set(name, new Sandbox({
          container,
          exports: { SandboxOutbound: outbound },
          id: { name, toString: () => name },
          storage: {
            async get<T>(key: string) { return storage.get(key) as T | undefined; },
            async put(key: string, value: unknown) { storage.set(key, value); },
          },
        }, {}));
      }
      return objects.get(name);
    },
    idFromName(name: string) {
      names.push(name);
      return name;
    },
  };
  const runtime = createCloudflareRuntime({ cloudflare, namespace, networkPolicy, sandboxId: "Task-1" });
  return { container, executions, files, names, objects, runtime, storage, timeouts };
}

describe("Cloudflare Sandbox Durable Object", () => {
  it("starts the Container on first use and runs commands, files and cleanup through the default stub", async () => {
    const { container, executions, files, names, runtime, timeouts } = setup({ normalizeId: true, sleepAfter: "30s" });
    const sandbox = await resolveSandbox({ runtime }, {});
    const session = await sandbox.open();

    expect(names).toEqual(["task-1"]);
    expect(container.starts).toEqual([{ enableInternet: true }]);
    expect(timeouts).toEqual([30_000]);

    const result = await session.exec("echo", ["hi"], { env: { NAME: "value" } });
    expect(result.stdout).toContain("/workspace|value|");
    expect(executions.at(-1)!.command.at(-1)).toBe("'echo' 'hi'");
    expect(executions.at(-1)!.options).toMatchObject({ cwd: "/workspace", env: { NAME: "value" } });

    await session.fs.writeFile("/workspace/a.txt", new TextEncoder().encode("hello"));
    expect(new TextDecoder().decode(files.get("/workspace/a.txt"))).toBe("hello");
    await expect(session.fs.readFile("/workspace/a.txt")).resolves.toEqual(new TextEncoder().encode("hello"));
    await expect(session.fs.readFile("/workspace/missing.txt")).resolves.toBeNull();
    await expect(session.fs.exists("/workspace/a.txt")).resolves.toBe(true);
    await expect(session.fs.exists("/workspace/missing.txt")).resolves.toBe(false);
    await session.fs.rename!("/workspace/a.txt", "/workspace/b.txt");
    expect([...files.keys()]).toContain("/workspace/b.txt");
    await session.fs.rm("/workspace/b.txt");
    expect(files.has("/workspace/b.txt")).toBe(false);

    await session.close();
    expect(container.destroyed).toBe(1);
  });

  it("reads the idle policy again at the next start after a failed read", async () => {
    const { container, timeouts } = fakeContainer();
    const { Files } = fakeFiles();
    const get = vi.fn()
      .mockRejectedValueOnce(new Error("transient storage failure"))
      .mockResolvedValue({ sleepAfter: "30s" });
    const sandbox = createDurableObjectSandbox({
      container,
      Files,
      id: "a",
      SandboxFileError: { is: (cause): cause is FileError => cause instanceof FileError },
      storage: { get, put: async () => {} },
    });

    await expect(sandbox.mkdir("/workspace/a")).rejects.toThrow("transient storage failure");
    (container as { running: boolean }).running = false;
    await expect(sandbox.mkdir("/workspace/a")).resolves.toEqual({ success: true });
    expect(timeouts).toEqual([30_000]);
  });

  it("retries a completed deletion after its response is lost", async () => {
    vi.useFakeTimers();
    const { files, objects, runtime } = setup();
    const session = await openSession({ runtime });
    await session.fs.writeFile("/workspace/output", new TextEncoder().encode("data"));
    const object = objects.get("Task-1")!;
    const remove = object.deleteFile.bind(object);
    const request = vi.spyOn(object, "deleteFile").mockImplementationOnce(async (path) => {
      await remove(path);
      throw Object.assign(new Error("Network connection lost."), { retryable: true });
    });

    const result = expect(session.fs.rm("/workspace/output")).resolves.toBeUndefined();
    await Promise.all([result, vi.runAllTimersAsync()]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(files.has("/workspace/output")).toBe(false);
  });

  it("resolves relative file operations against /workspace", async () => {
    const { files, runtime, timeouts } = setup();
    const session = await openSession({ runtime });
    expect(timeouts).toEqual([600_000]);
    await session.fs.mkdir("input", { recursive: true });
    await expect(session.fs.exists("input")).resolves.toBe(true);
    await session.fs.writeFile("input/a.txt", new TextEncoder().encode("relative"));
    expect(files.has("/workspace/input/a.txt")).toBe(true);
    await expect(session.fs.readFile("input/a.txt")).resolves.toEqual(new TextEncoder().encode("relative"));
    await expect(session.fs.readFile("input/missing.txt")).resolves.toBeNull();
    await expect(session.fs.exists("input/missing.txt")).resolves.toBe(false);
    await session.fs.rename!("input/a.txt", "/workspace/input/b.txt");
    await session.fs.rename!("/workspace/input/b.txt", "input/c.txt");
    await session.fs.rm("input/c.txt");
    await expect(session.fs.exists("input/c.txt")).resolves.toBe(false);
  });

  it("replays stdout and stderr when a process exits before log attachment", async () => {
    const { objects, runtime } = setup();
    const session = await openSession({ runtime });
    const object = objects.get("Task-1")!;
    const command = await object.startProcess("short-command");
    await expect(command.waitForExit()).resolves.toEqual({ exitCode: 0 });
    const events = await new Response(await object.streamProcessLogs(command.id)).text();
    expect(events).toContain("short-command");
    expect(events).toContain('"type":"stderr"');
    expect(events).toContain('"type":"exit"');

    const process = await session.spawn!("short-command");
    await expect(new Response(process.stdout).text()).resolves.toContain("short-command");
    await expect(new Response(process.stderr).text()).resolves.toBe("warning\n");
    await expect(process.wait()).resolves.toEqual({ code: 0 });
  });

  it.each(["stdout", "stderr"] as const)("propagates a Container %s read failure through process logs", async (type) => {
    const { container, objects, runtime } = setup();
    const session = await openSession({ runtime });
    const exec = container.exec.bind(container);
    container.exec = async (...args) => ({
      ...await exec(...args),
      [type]: new ReadableStream<Uint8Array>({
        start(controller) { controller.error(new Error(`${type} read failed`)); },
      }),
    });
    const object = objects.get("Task-1")!;
    const command = await object.startProcess("short-command");
    const events = await new Response(await object.streamProcessLogs(command.id)).text();
    expect(events).toContain(`"data":"${type} read failed","type":"error"`);
    expect(events).not.toContain('"type":"exit"');

    const process = await session.spawn!("short-command");
    await Promise.all([process.stdout, process.stderr].map(async (stream) => {
      await expect(new Response(stream).text()).rejects.toThrow(`${type} read failed`);
    }));
    await expect(process.wait()).resolves.toEqual({ code: 0 });
  });

  it.skipIf(process.platform === "win32").each([
    "sleep 600 & wait",
    "sleep 600 & exit 0",
    "sleep 600 >&2 & exit 0",
    "bash -c 'trap \"\" TERM; sleep 600' & exit 0",
  ])("times out descendants and drains output for %s", async (command) => {
    const timeout = gnuTimeout();
    const { container, objects, runtime } = setup();
    const session = await (await resolveSandbox({ runtime }, {})).open();
    const children: ReturnType<typeof spawn>[] = [];
    container.exec = async (command, options) => {
      const child = spawn(command[0] === "timeout" ? timeout : command[0]!, command.slice(1), { detached: true });
      children.push(child);
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout!.on("data", chunk => stdout.push(chunk));
      child.stderr!.on("data", chunk => stderr.push(chunk));
      const exitCode = new Promise<number>((resolve, reject) => {
        child.on("exit", code => resolve(code ?? 137));
        child.on("error", reject);
      });
      const closed = new Promise<void>(resolve => child.on("close", () => resolve()));
      options?.signal?.addEventListener("abort", () => child.kill());
      return {
        exitCode,
        stderr: null,
        stdin: null,
        stdout: null,
        kill: signal => { child.kill(signal); },
        async output() {
          await closed;
          return { exitCode: await exitCode, stderr: new Uint8Array(Buffer.concat(stderr)).buffer, stdout: new Uint8Array(Buffer.concat(stdout)).buffer };
        },
      };
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    onTestFinished(async () => {
      clearTimeout(timer);
      for (const child of children) {
        try { process.kill(-child.pid!, "SIGKILL"); } catch {}
      }
      await session.close();
    });
    for (const exitCode of [124, 137]) {
      await expect(objects.get("Task-1")!.exec(`exit ${exitCode}`, { timeout: 10_000 }))
        .resolves.toMatchObject({ exitCode, success: false });
    }
    await expect(objects.get("Task-1")!.exec("printf output; printf warning >&2; exit 4", { timeout: 10_000 }))
      .resolves.toEqual({ exitCode: 4, stderr: "warning", stdout: "output", success: false });
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Descendants kept output open")), 2_000);
    });
    await expect(Promise.race([
      objects.get("Task-1")!.exec(command, { timeout: 50 }),
      deadline,
    ])).rejects.toThrow("Command timed out after 50ms.");
    const processes = execFileSync("ps", ["-eo", "pgid=,stat="], { encoding: "utf8" });
    const group = children.at(-1)!.pid;
    const running = processes.trim().split("\n").filter((line) => {
      const [pgid, status] = line.trim().split(/\s+/);
      return Number(pgid) === group && !status!.startsWith("Z");
    });
    expect(running).toEqual([]);
  });

  it.skipIf(process.platform !== "linux").each([
    ["SIGTERM", "sleep $MARK & wait", "full image"],
    ["SIGKILL", "sleep $MARK & wait", "full image"],
    ["SIGKILL", "bash -c 'trap \"\" TERM; sleep $MARK' & sleep $MARK", "full image"],
    ["SIGINT", "sleep $MARK", "full image"],
    ["SIGTERM", "sleep $MARK & wait", "image without setsid"],
  ] as const)("sends %s to every process of a spawned command: %s (%s)", async (signal, template, image) => {
    const mark = `6${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
    const { container, objects, runtime } = setup();
    const session = await (await resolveSandbox({ runtime }, {})).open();
    const children: ReturnType<typeof spawn>[] = [];
    const bin = image === "full image" ? undefined : imageWithout("setsid");
    const env = bin ? { PATH: bin } : process.env;
    container.exec = async (command, options) => {
      const child = spawn(command[0]!, command.slice(1), { cwd: "/", env, stdio: ["pipe", "pipe", "pipe"] });
      children.push(child);
      const exitCode = new Promise<number>((resolve, reject) => {
        child.on("exit", (code, signal) => resolve(code ?? 128 + signals[signal as keyof typeof signals]));
        child.on("error", reject);
      });
      const stream = (readable: NodeJS.ReadableStream) => new ReadableStream<Uint8Array>({
        start(controller) {
          readable.on("data", chunk => controller.enqueue(new Uint8Array(chunk)));
          readable.on("end", () => controller.close());
        },
      });
      return {
        exitCode,
        stderr: options?.stderr === "ignore" ? null : stream(child.stderr!),
        stdin: null,
        stdout: options?.stdout === "ignore" ? null : stream(child.stdout!),
        kill: signal => { child.kill(signal); },
        async output() { throw new Error("not used"); },
      };
    };
    onTestFinished(async () => {
      for (const [pid] of markedProcesses(mark)) {
        try { process.kill(Number(pid), "SIGKILL"); } catch {}
      }
      if (bin) rmSync(bin, { force: true, recursive: true });
      await session.close();
    });
    const child = await objects.get("Task-1")!.startProcess(`echo started; ${template.replaceAll("$MARK", mark)}`);
    await vi.waitFor(() => expect(markedProcesses(mark).length).toBeGreaterThanOrEqual(template.includes("trap") ? 2 : 1));

    await child.kill(signal);

    await expect(child.waitForExit()).resolves.toEqual({ exitCode: 128 + signals[signal] });
    await vi.waitFor(() => expect(markedProcesses(mark)).toEqual([]));
    await expect(child.getLogs()).resolves.toEqual({ stderr: "", stdout: "started\n" });
    const groupFile = children[0]!.spawnargs.at(-1)!;
    expect(groupFile).toMatch(/^\/tmp\/vitehub-process-.+\.pgid$/);
    expect(existsSync(groupFile)).toBe(false);
  });

  it("streams spawned output live, forwards stdin and reports the exit code", async () => {
    const { executions, runtime } = setup();
    const session = await openSession({ runtime });
    const process = await session.spawn!("long-running", [], { stdin: true });
    const execution = executions.at(-1)!;
    expect(execution.options).toMatchObject({ stdin: "pipe" });

    const encoder = new TextEncoder();
    const reader = process.stdout.getReader();
    execution.stdout.enqueue(encoder.encode("first\n"));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first\n");

    const writer = process.stdin!.getWriter();
    await writer.write(encoder.encode("input"));
    await writer.close();
    await expect(execution.stdinText).resolves.toBe("input");

    execution.stdout.enqueue(encoder.encode("second\n"));
    execution.stderr.enqueue(encoder.encode("warning\n"));
    const stderr = new Response(process.stderr).text();
    execution.exit(4);

    expect(new TextDecoder().decode((await reader.read()).value)).toBe("second\n");
    expect((await reader.read()).done).toBe(true);
    await expect(stderr).resolves.toBe("warning\n");
    await expect(process.wait()).resolves.toEqual({ code: 4 });
  });

  it("does not open stdin unless the caller asks, and maps signal names", async () => {
    const { executions, runtime, timeouts } = setup({ keepAlive: true });
    const session = await openSession({ runtime });
    const process = await session.spawn!("long-running");
    const execution = executions.at(-1)!;

    expect(timeouts).toEqual([21_600_000]);
    expect(execution.options?.stdin).toBeUndefined();
    expect(process.stdin).toBeUndefined();
    await process.kill("SIGINT");
    expect(groupKills(executions)).toEqual([["2", groupFile(execution)]]);
    execution.exit(130);
  });

  it("feeds stdin to the native exec RPC and collects both output channels", async () => {
    const { executions, runtime } = setup();
    const session = await openSession({ runtime });
    const result = session.exec("long-running", [], { stdin: Uint8Array.of(0, 65) });
    const running = () => executions.find(execution => execution.command.at(-1) === "long-running");
    await vi.waitFor(() => expect(running()).toBeDefined());
    const execution = running()!;
    expect(execution.command.slice(0, 3)).toEqual(["timeout", "--signal=KILL", "180s"]);
    expect(execution.options?.stdin).toBe("pipe");
    await expect(execution.stdinText).resolves.toBe("\0A");
    const stdout = "x".repeat(1024 * 1024 + 1);
    execution.stdout.enqueue(new TextEncoder().encode(stdout));
    execution.stderr.enqueue(new TextEncoder().encode("warning"));
    execution.exit(3);
    await expect(result).resolves.toMatchObject({ code: 3, stdout, stderr: "warning" });
  });

  it("stops only the aborted command when exec times out or is cancelled", async () => {
    const { container, executions, runtime } = setup();
    const session = await openSession({ runtime });
    const controller = new AbortController();

    const running = () => executions.filter(execution => execution.command.at(-1) === "long-running");

    const cancelled = session.exec("long-running", [], { signal: controller.signal });
    await vi.waitFor(() => expect(running()).toHaveLength(1));
    controller.abort(new Error("cancel exec"));
    const rejection = expect(cancelled).rejects.toThrow("cancel exec");
    await vi.waitFor(() => expect(running()[0]!.signals).toEqual([14]));
    running()[0]!.exit(137);
    await rejection;

    const timeoutRejection = expect(session.exec("long-running", [], { timeout: 50 })).rejects.toThrow();
    await vi.waitFor(() => expect(running()[1]!.signals).toEqual([14]));
    running()[1]!.exit(137);
    await timeoutRejection;

    expect(container.destroyed).toBe(0);
    expect(container.running).toBe(true);
    await expect(session.exec("echo", ["still open"])).resolves.toMatchObject({ code: 0 });
    await session.close();
    expect(container.destroyed).toBe(1);
  });

  it("cancels an exec whose cancellation arrives before the command starts", async () => {
    const { executions, objects, runtime } = setup();
    await openSession({ runtime });
    const object = objects.get("Task-1")!;

    const before = executions.length;
    await object.cancelExec("early");
    await expect(object.exec("long-running", { id: "early", timeout: 60_000 })).rejects.toThrow("cancelled before it started");
    expect(executions).toHaveLength(before);
  });

  it("kills a spawned process when its signal aborts or its timeout elapses", async () => {
    const { container, executions, runtime } = setup();
    const session = await openSession({ runtime });
    const controller = new AbortController();
    const reason = new Error("cancel spawn");

    const cancelled = await session.spawn!("long-running", [], { signal: controller.signal });
    const first = executions.at(-1)!;
    controller.abort(reason);
    await vi.waitFor(() => expect(groupKills(executions)).toEqual([["9", groupFile(first)]]));
    first.exit(137);
    await expect(cancelled.wait()).rejects.toBe(reason);

    const timed = await session.spawn!("long-running", [], { timeout: 20 });
    const second = executions.at(-1)!;
    await vi.waitFor(() => expect(groupKills(executions).at(-1)).toEqual(["9", groupFile(second)]));
    second.exit(137);
    await expect(timed.wait()).rejects.toMatchObject({ name: "TimeoutError" });

    expect(container.destroyed).toBe(0);
  });

  it("starts the Container without internet for networkPolicy deny-all", async () => {
    const { container, executions, runtime } = setup(undefined, "deny-all");
    const sandbox = await resolveSandbox({ runtime }, {});
    const session = await sandbox.open();

    expect(sandbox.plan.executionAuthority.network).toBe("none");
    await session.exec("true");
    expect(container.starts).toEqual([{ enableInternet: false }]);
    expect(container.intercepts).toEqual([]);
    expect(executions.at(-1)!.options?.env?.NODE_EXTRA_CA_CERTS).toBeUndefined();
    await session.close();
  });

  it("sends only allowed hosts through the outbound entrypoint and trusts the interception CA in every command", async () => {
    const { container, executions, runtime } = setup(undefined, { allow: ["API.example.com", "*.github.com", "api.example.com."] });
    const sandbox = await resolveSandbox({ runtime }, {});
    const session = await sandbox.open();

    expect(sandbox.plan.executionAuthority.network).toBe("restricted");
    await session.exec("curl", ["https://api.example.com"], { env: { NAME: "value" } });
    expect(container.starts).toEqual([{ enableInternet: false }]);
    const fetcher = { fetcher: { allow: ["*.github.com", "api.example.com"] } };
    expect(container.intercepts).toEqual([
      ["http", "*.github.com", fetcher],
      ["https", "*.github.com", fetcher],
      ["http", "api.example.com", fetcher],
      ["https", "api.example.com", fetcher],
    ]);
    const ca = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
    const caEnv = { CURL_CA_BUNDLE: ca, GIT_SSL_CAINFO: ca, NODE_EXTRA_CA_CERTS: ca, REQUESTS_CA_BUNDLE: ca, SSL_CERT_FILE: ca };
    expect(executions.at(-1)!.options?.env).toMatchObject({ ...caEnv, NAME: "value" });

    const child = await session.spawn!("node", ["fetch.mjs"]);
    expect(executions.at(-1)!.options?.env).toMatchObject(caEnv);
    await child.wait();
    await session.close();
  });

  it("holds commands until the intercepts of a starting Container exist", async () => {
    const { container, executions } = fakeContainer();
    const { Files } = fakeFiles();
    const registered = deferred();
    const intercept = container.interceptOutboundHttp!.bind(container);
    container.interceptOutboundHttp = async (target, handler) => {
      await registered.promise;
      await intercept(target, handler);
    };
    const configuration = { networkPolicy: { allow: ["example.com"] } };
    const sandbox = createDurableObjectSandbox({
      container,
      exports: { SandboxOutbound: outbound },
      Files,
      id: "a",
      SandboxFileError: { is: (cause): cause is FileError => cause instanceof FileError },
      storage: { get: async <T>() => configuration as T, put: async () => {} },
    });

    const first = sandbox.exec("true");
    await vi.waitFor(() => expect(container.running).toBe(true));
    const second = sandbox.exec("true");
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(executions).toEqual([]);

    registered.resolve();
    await Promise.all([first, second]);
    expect(container.starts).toHaveLength(1);
    expect(container.intercepts.map(([protocol]) => protocol)).toEqual(["http", "https"]);
    expect(executions.map(execution => execution.command.join(" "))).toEqual(["/bin/bash -c true", "/bin/bash -c true", "/bin/bash -c true"]);
  });

  it("fetches only the hosts of the allowlist, whatever Host header the Container sends", async () => {
    const Outbound = createCloudflareSandboxOutbound({ WorkerEntrypoint: FakeDurableObject });
    const entrypoint = new Outbound({ props: { allow: ["*.github.com", "registry.npmjs.org"] } }, {});
    const fetch = vi.fn(async () => new Response("upstream"));
    vi.stubGlobal("fetch", fetch);
    try {
      const denied = await entrypoint.fetch(new Request("https://example.com/"));
      expect(denied.status).toBe(403);
      expect(await denied.text()).toContain("example.com is not in the Sandbox networkPolicy");
      expect((await entrypoint.fetch(new Request("https://github.com/"))).status).toBe(403);
      expect(fetch).not.toHaveBeenCalled();

      await expect((await entrypoint.fetch(new Request("https://registry.npmjs.org/left-pad"))).text()).resolves.toBe("upstream");
      await expect((await entrypoint.fetch(new Request("http://api.github.com/zen"))).text()).resolves.toBe("upstream");
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(allowsHost(["*.example.com"], "a.b.EXAMPLE.com.")).toBe(true);
    expect(allowsHost(["*.example.com"], "example.com")).toBe(false);
    expect(allowsHost(["*.example.com"], "badexample.com")).toBe(false);
  });

  it("restarts a running Container that started with another network policy", async () => {
    const { container, executions, timeouts } = fakeContainer();
    const { Files } = fakeFiles();
    const storage = new Map<string, unknown>();
    const Sandbox = createCloudflareSandboxDurableObject({
      DurableObject: FakeDurableObject,
      Files,
      outboundEntrypoint: "SandboxOutbound",
      SandboxFileError: { is: (cause): cause is FileError => cause instanceof FileError },
    });
    const ctx = {
      container,
      exports: { SandboxOutbound: outbound },
      id: { name: "shared", toString: () => "shared" },
      storage: {
        async get<T>(key: string) { return storage.get(key) as T | undefined; },
        async put(key: string, value: unknown) { storage.set(key, value); },
      },
    };
    await new Sandbox(ctx, {}).exec("true");
    expect(container.starts).toEqual([{ enableInternet: true }]);

    await new Sandbox(ctx, {}).configure({ networkPolicy: "allow-all", sleepAfter: "30s" });
    expect(container.destroyed).toBe(0);
    expect(timeouts.at(-1)).toBe(30_000);

    const object = new Sandbox(ctx, {});
    await object.configure({ networkPolicy: { allow: ["api.example.com"] } });
    expect(container.destroyed).toBe(1);
    await object.exec("true");
    expect(container.starts).toEqual([{ enableInternet: true }, { enableInternet: false }]);
    expect(container.intercepts.map(([protocol, host]) => `${protocol}:${host}`)).toEqual(["http:api.example.com", "https:api.example.com"]);
    expect(executions.length).toBe(4);
  });

  it("does not start a Container for an allowlist when the Worker does not export the outbound entrypoint", async () => {
    const { container } = fakeContainer();
    const { Files } = fakeFiles();
    const configuration = { networkPolicy: { allow: ["api.example.com"] } };
    const sandbox = createDurableObjectSandbox({
      container,
      Files,
      id: "a",
      SandboxFileError: { is: (cause): cause is FileError => cause instanceof FileError },
      storage: { get: async <T>() => configuration as T, put: async () => {} },
    });

    await expect(sandbox.exec("true")).rejects.toThrow("needs the \"SandboxOutbound\" entrypoint in ctx.exports");
    expect(container.starts).toEqual([]);
  });

  it("reads sleepAfter in 0.x units", () => {
    expect(parseDuration(90)).toBe(90_000);
    expect(parseDuration("5m")).toBe(300_000);
    expect(parseDuration("1h")).toBe(3_600_000);
    expect(parseDuration("250ms")).toBe(250);
    expect(() => parseDuration("soon")).toThrow("Invalid Cloudflare sleepAfter");
  });

  it("evicts old finished processes by count, retained bytes, and retention ttl", async () => {
    vi.useFakeTimers();
    const { objects, runtime } = setup();
    await openSession({ runtime });
    const object = objects.get("Task-1")!;

    const ids: string[] = [];
    for (let index = 0; index < 24; index++) {
      const command = await object.startProcess(`short-${index}`);
      await command.waitForExit();
      ids.push(command.id);
    }
    await vi.advanceTimersByTimeAsync(0);

    await expect(object.streamProcessLogs(ids[0]!)).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_PROCESS_NOT_FOUND" });
    await expect(object.streamProcessLogs(ids[7]!)).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_PROCESS_NOT_FOUND" });
    const newest = await object.streamProcessLogs(ids.at(-1)!);
    await expect(new Response(newest).text()).resolves.toContain("short-23");
    await expect(object.streamProcessLogs(ids.at(-1)!)).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_PROCESS_NOT_FOUND" });

    await vi.advanceTimersByTimeAsync(60_000);
    await expect(object.streamProcessLogs(ids.at(-2)!)).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_PROCESS_NOT_FOUND" });
  });

  it("evicts finished processes when buffered output exceeds the 16 MiB retention budget", async () => {
    const encoder = new TextEncoder();
    const payload = encoder.encode("x".repeat(4 * 1024 * 1024));
    const { container, objects, runtime } = setup();
    await openSession({ runtime });
    const object = objects.get("Task-1")!;
    container.exec = async () => ({
      exitCode: Promise.resolve(0),
      stderr: new ReadableStream({ start(controller) { controller.close(); } }),
      stdin: null,
      stdout: new ReadableStream({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      }),
      kill() {},
      async output() {
        return { exitCode: 0, stderr: new ArrayBuffer(0), stdout: new ArrayBuffer(0) };
      },
    });

    const ids: string[] = [];
    for (let index = 0; index < 5; index++) {
      const command = await object.startProcess(`big-${index}`);
      await command.waitForExit();
      ids.push(command.id);
    }
    await new Promise(resolve => setTimeout(resolve, 20));

    let retained = 0;
    for (const id of ids) {
      const outcome = await object.streamProcessLogs(id).then(
        async (stream) => {
          await stream.cancel();
          return "retained";
        },
        (error: unknown) => (error && typeof error === "object" && "code" in error ? String(error.code) : String(error)),
      );
      if (outcome === "retained") retained++;
      else expect(outcome).toBe("SANDBOX_CLOUDFLARE_PROCESS_NOT_FOUND");
    }
    expect(retained).toBeLessThanOrEqual(2);
  });

  it("preserves the exact 8 MiB stdout tail and 16 MiB event buffer cap across high-volume chunks", async () => {
    const encoder = new TextEncoder();
    const { container, objects, runtime } = setup();
    await openSession({ runtime });
    const object = objects.get("Task-1")!;
    const chunkSize = 8193;
    const totalChunks = 2500;
    const chunks = Array.from({ length: totalChunks }, (_, index) => {
      const label = `${String(index).padStart(6, "0")}:`;
      return `${label}${"x".repeat(chunkSize - label.length)}`;
    });
    container.exec = async () => {
      let sent = 0;
      let finish!: (code: number) => void;
      const exitCode = new Promise<number>(resolve => { finish = resolve; });
      return {
        exitCode,
        stderr: new ReadableStream({ start(controller) { controller.close(); } }),
        stdin: null,
        stdout: new ReadableStream({
          pull(controller) {
            if (sent < chunks.length) controller.enqueue(encoder.encode(chunks[sent++]!));
            else {
              controller.close();
              finish(0);
            }
          },
        }),
        kill() {},
        async output() {
          return { exitCode: 0, stderr: new ArrayBuffer(0), stdout: new ArrayBuffer(0) };
        },
      };
    };

    const command = await object.startProcess("noisy");
    await command.waitForExit();
    const stream = await object.streamProcessLogs(command.id);
    const sseText = await new Response(stream).text();
    const logs = await command.getLogs();

    const maxOutput = 8 * 1024 * 1024;
    const expectedTail = chunks.slice(-Math.ceil(maxOutput / chunkSize)).join("").slice(-maxOutput);
    expect(logs.stdout.length).toBe(maxOutput);
    expect(logs.stdout).toBe(expectedTail);

    const parsedEvents = sseText.trim().split("\n\n").map(block => JSON.parse(block.replace(/^data: /, "")) as { data?: string; type: string });
    const stdoutEvents = parsedEvents.filter(event => event.type === "stdout");
    const bufferedChars = stdoutEvents.reduce((sum, event) => sum + (event.data?.length ?? 0), 0);
    expect(bufferedChars).toBeLessThanOrEqual(2 * maxOutput);
    expect(stdoutEvents.at(-1)?.data).toBe(chunks.at(-1));
    expect(parsedEvents.at(-1)).toEqual({ exitCode: 0, type: "exit" });
  });

  it("parses SSE log streams when CRLF and LF delimiters are split across chunks", async () => {
    const encoder = new TextEncoder();
    const fragments = [
      'data: {"type":"stdout","data":"one"}\r',
      '\n\r\ndata: {"type":"stderr","data":"two"}\r\n',
      '\r\ndata: {"type":"stdout","data":"thr',
      'ee"}\r\n\r',
      '\ndata: {"type":"stdout","data":"four"}\n',
      '\ndata: {"type":"stdout","data":"five"}\n\r',
      '\ndata: {"type":"exit","exitCode":0}\r\n\r\n',
    ];
    const stub = {
      async cancelExec() {},
      async destroy() {},
      async exec() { return { exitCode: 0, stderr: "", stdout: "", success: true }; },
      async readFile() { return { content: "", success: true }; },
      async startProcess() {
        return {
          id: "split-sse",
          async getLogs() { return { stderr: "", stdout: "" }; },
          async kill() {},
          async waitForExit() { return { exitCode: 0 }; },
        };
      },
      async streamProcessLogs() {
        let index = 0;
        return new ReadableStream<Uint8Array>({
          pull(controller) {
            if (index >= fragments.length) return controller.close();
            controller.enqueue(encoder.encode(fragments[index++]!));
          },
        });
      },
      async writeFile() { return { success: true }; },
    };
    const runtime = createCloudflareRuntime({
      getSandbox: () => stub,
      namespace: { get: () => stub, idFromName: name => name },
    });
    const session = await openSession({ runtime });
    const proc = await session.spawn!("split");
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await expect(proc.wait()).resolves.toEqual({ code: 0 });
    expect(stdout).toBe("onethreefourfive");
    expect(stderr).toBe("two");
    await session.close();
  });
});
