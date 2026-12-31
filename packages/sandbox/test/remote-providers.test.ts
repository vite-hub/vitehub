import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

import { deferred } from "./support/fs.ts";
import {
  cloudflareNamespace,
  cloudflareStub,
  openCloudflareSession,
  openVercelSession,
  vercelCommand,
  vercelInstance,
} from "./support/providers.ts";
import { tempRoot } from "./support/temp-root.ts";
import { createCloudflareRuntime, type CloudflareSandboxStub } from "../src/cloudflare.ts";
import { resolveSandbox } from "../src/internal/resolve.ts";
import { createVercelRuntime, type VercelSandboxCommand, type VercelSandboxCreateOptions, type VercelSandboxNetworkPolicy, type VercelSandboxInstance } from "../src/vercel.ts";
import { useSandbox } from "../src/index.ts";

afterEach(() => vi.useRealTimers());

describe("remote Sandbox providers", () => {
  it.each(["cloudflare", "vercel"] as const)("retries failed %s cleanup without reopening the session", async (provider) => {
    const cleanup = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("provider cleanup failed"))
      .mockResolvedValue(undefined);
    const stub = cloudflareStub();
    stub.destroy = cleanup;
    const instance = vercelInstance();
    instance.stop = cleanup;
    const runtime = provider === "cloudflare"
      ? createCloudflareRuntime({ getSandbox: () => stub, namespace: cloudflareNamespace(stub) })
      : createVercelRuntime({ create: async () => instance });
    const sandbox = await resolveSandbox({ runtime }, {});
    const session = await sandbox.open();

    await expect(session.close()).rejects.toThrow("provider cleanup failed");
    await expect(session.exec("probe")).rejects.toThrow("Sandbox session is closed");
    await expect(session.fs.exists("/workspace")).rejects.toThrow("Sandbox session is closed");

    await session.close();
    await session.close();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("runs Vercel commands without a login shell, so a profile keeps the PATH", async () => {
    const home = await tempRoot("vitehub-vercel-profile-");
    await writeFile(join(home, ".profile"), "export PATH=/from/profile\n");
    const instance = vercelInstance();
    instance.runCommand = async (options) => {
      if (!options.args?.some(arg => arg.includes("printenv"))) return vercelCommand("");
      const stdout = await new Promise<string>((resolve, reject) => execFile(options.cmd, options.args ?? [], { env: { ...options.env, HOME: home } }, (error, out) => error ? reject(error) : resolve(out)));
      return vercelCommand(stdout);
    };
    const session = await openVercelSession(instance);
    await expect(session.exec("printenv", ["PATH"], { env: { PATH: process.env.PATH! } })).resolves.toMatchObject({ stdout: `${process.env.PATH}\n` });
  });

  it("streams Vercel process output before exit and forwards stdin only when requested", async () => {
    const spawned: Array<{ stdin?: boolean }> = [];
    const written: string[] = [];
    let stdinClosed = 0;
    const finished = deferred();
    const instance = vercelInstance();
    instance.runCommand = async (options) => {
      if (options.args?.[1] !== "provider") return vercelCommand("");
      spawned.push({ stdin: options.stdin });
      return {
        ...vercelCommand(""),
        async closeStdin() { stdinClosed++; },
        async *logs() {
          yield { data: "ready\n", stream: "stdout" as const };
          await finished.promise;
          yield { data: "done\n", stream: "stderr" as const };
        },
        async stdout() { await finished.promise; return "ready\n"; },
        async wait() { await finished.promise; return { exitCode: 0 }; },
        async writeStdin(data) { written.push(new TextDecoder().decode(data)); },
      };
    };
    const session = await openVercelSession(instance);
    const child = await session.spawn!("provider", [], { stdin: true });
    const stdout = child.stdout.getReader();
    const firstChunk = await Promise.race([
      stdout.read().then(chunk => new TextDecoder().decode(chunk.value)),
      new Promise(resolve => setTimeout(resolve, 1000, "still buffered")),
    ]);
    expect(firstChunk).toBe("ready\n");

    const stdin = child.stdin!.getWriter();
    await stdin.write(new TextEncoder().encode("request\n"));
    await stdin.close();
    expect(written).toEqual(["request\n"]);
    expect(stdinClosed).toBe(1);

    finished.resolve();
    await expect(new Response(child.stderr).text()).resolves.toBe("done\n");
    await expect(child.wait()).resolves.toEqual({ code: 0 });

    const withoutInput = await session.spawn!("provider");
    expect(withoutInput.stdin).toBeUndefined();
    expect(spawned).toEqual([{ stdin: true }, { stdin: undefined }]);
    await withoutInput.wait();
  });

  it.each([["writeStdin", 404], ["closeStdin", 400]] as const)("collects Vercel exec output when %s reports closed input (%i)", async (operation, status) => {
    const stdout = "x".repeat(1024 * 1024 + 1);
    const stderr = "y".repeat(1024 * 1024 + 1);
    const instance = vercelInstance();
    const closed = vi.fn(async () => {
      throw Object.assign(new Error("stdin closed"), {
        response: new Response(null, { status }),
        json: { error: { code: "command_stdin_unavailable" } },
      });
    });
    instance.runCommand = async options => options.args?.[1] !== "provider" ? vercelCommand("") : ({
      ...vercelCommand(stdout),
      async stderr() { return stderr; },
      async wait() { return { exitCode: 3 }; },
      [operation]: closed,
    });
    const session = await openVercelSession(instance);
    await expect(session.exec("provider", [], { stdin: "input" })).resolves.toMatchObject({ code: 3, stdout, stderr });
    expect(closed).toHaveBeenCalledOnce();
  });

  it("kills only the Vercel exec command on a fatal stdin failure", async () => {
    const instance = vercelInstance();
    const kill = vi.fn(async () => {});
    const stop = vi.spyOn(instance, "stop");
    const failure = Object.assign(new Error("write failed"), { response: new Response(null, { status: 400 }) });
    instance.runCommand = async options => options.args?.[1] !== "provider" ? vercelCommand("") : ({
      ...vercelCommand(""),
      kill,
      async writeStdin() { throw failure; },
    });
    const session = await openVercelSession(instance);
    await expect(session.exec("provider", [], { stdin: "input" })).rejects.toBe(failure);
    expect(kill).toHaveBeenCalledWith("SIGKILL");
    expect(stop).not.toHaveBeenCalled();
    await expect(session.exec("next")).resolves.toMatchObject({ code: 0 });
  });

  it.each(["stderr", "stdout"] as const)("bounds unread Vercel %s without blocking the other channel", async (unread) => {
    const consumed = unread === "stderr" ? "stdout" : "stderr";
    const { child } = await spawnVercelCommand({
      ...vercelCommand(""),
      async *logs() {
        for (let index = 0; index < 128; index++) {
          yield { data: "é".repeat(32 * 1024), stream: unread };
        }
        yield { data: "still live\n", stream: consumed };
      },
    });
    await expect(new Response(child[consumed]).text()).resolves.toBe("still live\n");
    await expect(child[unread].getReader().read()).rejects.toThrow(`${unread} exceeded the 1048576-byte output buffer limit`);
  });

  it("bounds Vercel output when a reader stops keeping up", async () => {
    const resumed = deferred();
    const { child } = await spawnVercelCommand({
      ...vercelCommand(""),
      async *logs() {
        yield { data: "first\n", stream: "stderr" as const };
        await resumed.promise;
        for (let index = 0; index < 128; index++) {
          yield { data: "x".repeat(64 * 1024), stream: "stderr" as const };
        }
        yield { data: "still live\n", stream: "stdout" as const };
      },
    });
    onTestFinished(() => resumed.resolve());
    const reader = child.stderr.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first\n");
    resumed.resolve();
    await expect(new Response(child.stdout).text()).resolves.toBe("still live\n");
    await expect(reader.read()).rejects.toThrow("stderr exceeded the 1048576-byte output buffer limit");
  });

  it.each([
    { label: "multi-megabyte", data: "x".repeat(4 * 1024 * 1024) },
    { label: "multibyte", data: "é".repeat(768 * 1024) },
  ])("bounds encoding allocations for oversized $label Vercel log entries", async ({ data }) => {
    const resumed = deferred();
    const prefix = "queued\n";
    const { child } = await spawnVercelCommand({
      ...vercelCommand(""),
      async *logs() {
        await resumed.promise;
        yield { data: prefix, stream: "stderr" as const };
        yield { data, stream: "stderr" as const };
        yield { data: "still live\n", stream: "stdout" as const };
      },
    });
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    const encodeInto = vi.spyOn(TextEncoder.prototype, "encodeInto");
    onTestFinished(() => {
      encode.mockRestore();
      encodeInto.mockRestore();
    });
    resumed.resolve();
    await expect(new Response(child.stdout).text()).resolves.toBe("still live\n");
    await expect(child.stderr.getReader().read()).rejects.toMatchObject({ code: "SANDBOX_R0159" });
    const capacity = 1024 * 1024 - prefix.length;
    for (const [index, [input]] of encode.mock.calls.entries()) {
      if (input === data) expect(encode.mock.results[index]!.value.byteLength).toBeLessThanOrEqual(capacity);
    }
    for (const [input, destination] of encodeInto.mock.calls) {
      if (input === data) expect(destination.byteLength).toBeLessThanOrEqual(capacity);
    }
  });

  it.each(["stderr", "stdout"] as const)("keeps Vercel %s live after cancelling its sibling", async (consumed) => {
    const resumed = deferred();
    const cancelled = consumed === "stderr" ? "stdout" : "stderr";
    const { child } = await spawnVercelCommand({
      ...vercelCommand(""),
      async *logs() {
        await resumed.promise;
        yield { data: "ignored\n", stream: cancelled };
        yield { data: "still live\n", stream: consumed };
      },
    });
    onTestFinished(() => resumed.resolve());
    await child[cancelled].cancel();
    resumed.resolve();
    await expect(new Response(child[consumed]).text()).resolves.toBe("still live\n");
  });

  it("closes the Vercel log iterator when both channels are cancelled during a pending read", async () => {
    let signal: AbortSignal | undefined;
    const resumed = deferred();
    const closed = vi.fn();
    const { child } = await spawnVercelCommand({
      ...vercelCommand(""),
      async *logs(options?: { signal?: AbortSignal }) {
        signal = options?.signal;
        try {
          signal?.addEventListener("abort", () => resumed.resolve(), { once: true });
          await resumed.promise;
          yield { data: "late output", stream: "stdout" as const };
        } finally {
          closed();
        }
      },
    });
    onTestFinished(() => resumed.resolve());
    await child.stdout.cancel();
    expect(closed).not.toHaveBeenCalled();
    await child.stderr.cancel();
    expect(closed).toHaveBeenCalledOnce();
    expect(signal?.aborted).toBe(true);
  });

  it.each([
    ["ignores", new DOMException("Log transport aborted", "AbortError"), undefined],
    ["reports", new Error("log transport close failed"), "log transport close failed"],
  ] as const)("%s a Vercel log iterator close failure when both channels are cancelled", async (_label, failure, message) => {
    const { child } = await spawnVercelCommand({
      ...vercelCommand(""),
      logs(options?: { signal?: AbortSignal }) {
        return {
          [Symbol.asyncIterator]: () => ({
            next: () => new Promise<IteratorResult<{ data: string; stream: "stdout" }>>((_resolve, reject) => {
              options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
            }),
            return: () => Promise.reject(failure),
          }),
        };
      },
    });
    await child.stdout.cancel();
    if (message) await expect(child.stderr.cancel()).rejects.toThrow(message);
    else await expect(child.stderr.cancel()).resolves.toBeUndefined();
  });

  it.each([false, true])("reports Vercel log close failures without masking read failures (read failed: %s)", async (readFailed) => {
    const readError = new Error("log transport read failed");
    const closeError = new Error("log transport close failed");
    const { child } = await spawnVercelCommand({
      ...vercelCommand(""),
      logs() {
        return {
          [Symbol.asyncIterator]: () => ({
            async next() {
              if (readFailed) throw readError;
              return { done: true as const, value: undefined };
            },
            return: () => Promise.reject(closeError),
          }),
        };
      },
    });
    await Promise.all([child.stdout, child.stderr].map((stream) => readFailed
      ? expect(stream.getReader().read()).rejects.toMatchObject({
          name: "AggregateError", errors: [readError, closeError],
        })
      : expect(stream.getReader().read()).rejects.toBe(closeError)));
  });

  it.each(["cloudflare", "vercel"] as const)("uses the shared command listing through the %s Sandbox interface", async provider => {
    const output = "f\t7\t/workspace/with\ttab\0d\t0\t/workspace/nested\0";
    const stub = cloudflareStub(async command => ({
      exitCode: 0, stderr: "", stdout: command.startsWith("find ") ? output : "", success: true,
    }));
    const instance = vercelInstance();
    instance.runCommand = async options => vercelCommand(options.args?.[1]?.startsWith("find ") ? output : "");
    const session = provider === "cloudflare"
      ? await openCloudflareSession(stub)
      : await openVercelSession(instance);
    await expect(session.fs.list("/workspace")).resolves.toEqual([
      { path: "/workspace/nested", size: undefined, type: "directory" },
      { path: "/workspace/with\ttab", size: 7, type: "file" },
    ]);
  });

  it("resolves a selected Cloudflare runtime through the public Sandbox root", async () => {
    const stub = cloudflareStub();
    const sandbox = await resolveSandbox({
      runtime: { getSandbox: () => stub, kind: "cloudflare", namespace: cloudflareNamespace(stub) },
    }, {}, { requires: ["node", "npm"] });

    expect(sandbox.plan.requirements).toEqual([
      { command: "node", name: "node" },
      { command: "npm", name: "npm" },
    ]);
    const session = await sandbox.open({ id: "selected-cloudflare" });
    expect(session.id).toBe("selected-cloudflare");
    await session.close();
  });

  it("reports remote requirement output without exposing Sandbox environment values", async () => {
    const stub = cloudflareStub(async () => ({
      exitCode: 2,
      stderr: "",
      stdout: "credential remote-secret was rejected",
      success: false,
    }));
    const sandbox = await resolveSandbox({
      env: { ACCESS_TOKEN: "remote-secret" },
      requires: [{ command: "node", args: ["--version"], timeout: 5_000 }],
      runtime: { getSandbox: () => stub, kind: "cloudflare", namespace: cloudflareNamespace(stub) },
    }, {});

    expect(sandbox.plan.requirements).toEqual([
      { command: "node", name: "node --version", timeout: 5_000 },
    ]);
    const failure = await sandbox.open().catch((error: unknown) => error as Error) as Error;
    expect(failure.message).toContain("exit code 2: credential [redacted] was rejected");
    expect(failure.message).not.toContain("remote-secret");
  });

  it("bounds remote requirement checks with their configured timeout", async () => {
    let finish!: () => void;
    const stub = cloudflareStub(async () => {
      await new Promise<void>(resolve => finish = resolve);
      return { exitCode: 137, stderr: "", stdout: "", success: false };
    });
    stub.cancelExec = async () => finish();
    const sandbox = await resolveSandbox({
      requires: [{ command: "node", timeout: 20 }],
      runtime: { getSandbox: () => stub, kind: "cloudflare", namespace: cloudflareNamespace(stub) },
    }, {});

    await expect(sandbox.open()).rejects.toThrow("timed out after 20ms");
  });

  it("preserves caller cancellation during remote requirement checks", async () => {
    const stub = cloudflareStub(async () => await new Promise<never>(() => {}));
    const sandbox = await resolveSandbox({
      requires: ["node"],
      runtime: { getSandbox: () => stub, kind: "cloudflare", namespace: cloudflareNamespace(stub) },
    }, {});
    const controller = new AbortController();
    const reason = new Error("cancel requirement setup");

    const opening = sandbox.open({ signal: controller.signal });
    controller.abort(reason);

    await expect(opening).rejects.toBe(reason);
  });

  it("streams Cloudflare spawn output until the process exits", async () => {
    const exited = deferred();
    let emit!: (event: Record<string, unknown>) => void;
    let end!: () => void;
    const logs = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        emit = event => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        end = () => controller.close();
      },
    });
    const stub = cloudflareStub(undefined, {
      async startProcess() {
        return {
          async getLogs() { return { stderr: "", stdout: "first\n" }; },
          id: "process-1",
          async kill() {},
          async waitForExit() {
            await exited.promise;
            return { exitCode: 3 };
          },
        };
      },
      async streamProcessLogs(processId) {
        expect(processId).toBe("process-1");
        return logs;
      },
    });
    const session = await openCloudflareSession(stub);
    const process = await session.spawn!("long-running");
    const stdout = new Response(process.stdout).text();
    const stderr = new Response(process.stderr).text();

    emit({ type: "process_info", processId: "process-1" });
    emit({ data: "first\n", type: "stdout" });
    await new Promise(resolve => setTimeout(resolve, 10));
    emit({ data: "second\n", type: "stdout" });
    emit({ data: "warning\n", type: "stderr" });
    emit({ exitCode: 3, type: "exit" });
    end();
    exited.resolve();

    await expect(stdout).resolves.toBe("first\nsecond\n");
    await expect(stderr).resolves.toBe("warning\n");
    await expect(process.wait()).resolves.toEqual({ code: 3 });
  });

  it.each(["stderr", "stdout"] as const)("bounds unread Cloudflare %s without blocking the other channel", async (unread) => {
    const consumed = unread === "stderr" ? "stdout" : "stderr";
    const encoder = new TextEncoder();
    const event = (value: Record<string, unknown>) => encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
    const stub = cloudflareStub(undefined, {
      async startProcess() {
        return {
          async getLogs() { return { stderr: "", stdout: "" }; },
          id: "process-1",
          async kill() {},
          async waitForExit() { return { exitCode: 0 }; },
        };
      },
      async streamProcessLogs() {
        let index = 0;
        return new ReadableStream<Uint8Array>({
          pull(controller) {
            if (index < 128) controller.enqueue(event({ data: "é".repeat(32 * 1024), type: unread }));
            else if (index === 128) controller.enqueue(event({ data: "still live\n", type: consumed }));
            else {
              controller.enqueue(event({ exitCode: 0, type: "exit" }));
              controller.close();
            }
            index++;
          },
        });
      },
    });
    const session = await openCloudflareSession(stub);
    const process = await session.spawn!("noisy");
    await expect(new Response(process[consumed]).text()).resolves.toBe("still live\n");
    await expect(process[unread].getReader().read()).rejects.toMatchObject({ code: "SANDBOX_R0159" });
  });

  it("collects Cloudflare exec output with stdin without the spawn log limit", async () => {
    const stdout = "x".repeat(1024 * 1024 + 1);
    const stderr = "y".repeat(1024 * 1024 + 1);
    const written: number[] = [];
    const exited = deferred();
    const stub = cloudflareStub(undefined, {
      async startProcess(_command, options) {
        expect(options?.stdin).toBe(true);
        return {
          async getLogs() { return { stderr, stdout }; },
          id: "process-1",
          async kill() { exited.resolve(); },
          stdin: new WritableStream({
            write(chunk: Uint8Array) { written.push(...chunk); },
            close: () => exited.resolve(),
          }),
          async waitForExit() { await exited.promise; return { exitCode: 4 }; },
        };
      },
      async streamProcessLogs() {
        return new Response(`data: ${JSON.stringify({ type: "stdout", data: stdout })}\n\n`).body!;
      },
    });
    const session = await openCloudflareSession(stub);
    await expect(session.exec("provider", [], { stdin: Uint8Array.of(0, 255) })).resolves.toMatchObject({ code: 4, stdout, stderr });
    expect(written).toEqual([0, 255]);
  });

  it("enforces Cloudflare's default exec deadline with stdin", async () => {
    const stub = cloudflareStub();
    const exited = deferred();
    const kill = vi.fn(async () => exited.resolve());
    const deadline = new AbortController();
    const start = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    stub.startProcess = async () => ({
      async getLogs() { return { stderr: "", stdout: "" }; },
      id: "process-1",
      kill,
      stdin: new WritableStream(),
      async waitForExit() { await exited.promise; return { exitCode: 0 }; },
    });
    const session = await openCloudflareSession(stub);
    onTestFinished(() => {
      exited.resolve();
      start.mockRestore();
    });
    const result = session.exec("provider", [], { stdin: "input" });
    await new Promise(resolve => setImmediate(resolve));
    deadline.abort(new DOMException("test deadline", "TimeoutError"));
    await expect(result).rejects.toMatchObject({ name: "TimeoutError" });
    expect(start).toHaveBeenCalledWith(180_000);
    expect(kill).toHaveBeenCalledWith("KILL");
  });

  it("reads Cloudflare spawn logs after exit when the stub cannot stream them", async () => {
    let output = "first\n";
    const exited = deferred();
    const stub = cloudflareStub(undefined, {
      async startProcess() {
        return {
          async getLogs() { return { stderr: "", stdout: output }; },
          id: "process-1",
          async kill() {},
          async waitForExit() {
            await exited.promise;
            return { exitCode: 0 };
          },
        };
      },
    });
    const session = await openCloudflareSession(stub);
    const process = await session.spawn!("long-running");
    const stdout = new Response(process.stdout).text();

    await new Promise(resolve => setTimeout(resolve, 10));
    output += "second\n";
    exited.resolve();

    await expect(stdout).resolves.toBe("first\nsecond\n");
  });

  it("normalizes authority from tagged remote runtimes", async () => {
    const stub = cloudflareStub();
    const cloudflare = await resolveSandbox({
      runtime: { getSandbox: () => stub, kind: "cloudflare", namespace: cloudflareNamespace(stub) },
    }, {});
    const vercel = await resolveSandbox({
      runtime: { create: async () => vercelInstance(), kind: "vercel" },
    }, {});

    for (const sandbox of [cloudflare, vercel]) {
      expect(Object.isFrozen(sandbox.plan)).toBe(true);
      expect(Object.isFrozen(sandbox.plan.executionAuthority)).toBe(true);
      expect(Object.isFrozen(sandbox.plan.executionAuthority.filesystem)).toBe(true);
      const session = await sandbox.open();
      expect(session.executionAuthority).toBe(sandbox.plan.executionAuthority);
      await session.close();
    }
  });

  it("retries a safe Cloudflare request when the host marks the failure retryable", async () => {
    vi.useFakeTimers();
    const stub = cloudflareStub();
    const session = await openCloudflareSession(stub);
    let writes = 0;
    stub.writeFile = async () => {
      writes++;
      if (writes === 1) throw hostError("Internal error in Durable Object storage.", { retryable: true });
      return { success: true };
    };

    const result = session.fs.writeFile("/workspace/output", new TextEncoder().encode("data"));
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toBeUndefined();
    expect(writes).toBe(2);
  });

  it.each([
    { flags: { overloaded: true, retryable: true }, name: "an overloaded Durable Object" },
    { flags: { retryable: false }, name: "a non-retryable failure" },
  ])("does not retry a safe Cloudflare request after $name", async ({ flags }) => {
    vi.useFakeTimers();
    const stub = cloudflareStub();
    const session = await openCloudflareSession(stub);
    let writes = 0;
    stub.writeFile = async () => {
      writes++;
      throw hostError("Network connection lost.", flags);
    };

    const result = session.fs.writeFile("/workspace/output", new TextEncoder().encode("data"));
    const rejection = expect(result).rejects.toThrow("writeFile failed: Network connection lost.");
    await vi.runAllTimersAsync();
    await rejection;
    expect(writes).toBe(1);
  });

  it.each(["exec", "writeFile"] as const)("does not retry Cloudflare %s when a cold-start error is explicitly non-retryable", async (operation) => {
    vi.useFakeTimers();
    const stub = cloudflareStub();
    const session = await openCloudflareSession(stub);
    const failure = hostError("The container is starting. Please retry in a moment.", { retryable: false });
    const request = vi.fn(async () => { throw failure; });
    stub[operation] = request;

    const result = operation === "exec"
      ? session.exec("probe")
      : session.fs.writeFile("/workspace/output", new TextEncoder().encode("data"));
    const rejection = expect(result).rejects.toMatchObject({ cause: failure, retryable: false });
    await vi.runAllTimersAsync();
    await rejection;
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(["exists", "list"] as const)("retries the safe Cloudflare %s fallback after a lost connection", async (query) => {
    vi.useFakeTimers();
    const stub = cloudflareStub();
    const session = await openCloudflareSession(stub);
    const request = vi.fn<CloudflareSandboxStub["exec"]>()
      .mockRejectedValueOnce(hostError("Network connection lost.", { retryable: true }))
      .mockResolvedValue({ exitCode: 0, stderr: "", stdout: "f\t4\t/workspace/output\0", success: true });
    stub.exec = request;

    const result = query === "exists"
      ? expect(session.fs.exists("/workspace/output")).resolves.toBe(true)
      : expect(session.fs.list("/workspace")).resolves.toEqual([{ path: "/workspace/output", size: 4, type: "file" }]);
    await Promise.all([result, vi.advanceTimersByTimeAsync(1_000)]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]![0]).toMatch(query === "exists" ? /^test -e / : /^find /);
  });

  it("retries a Cloudflare command that failed before the Container was ready", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const stub = cloudflareStub(async () => {
      calls++;
      if (calls === 1) throw new Error("The container is starting. Please retry in a moment.");
      return { exitCode: 0, stderr: "", stdout: "ready", success: true };
    });
    const session = await openCloudflareSession(stub);

    const result = session.exec("probe");
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toMatchObject({ code: 0, stdout: "ready" });
    expect(calls).toBe(2);
  });

  it("never retries a Cloudflare command and exposes the host retryable flag", async () => {
    vi.useFakeTimers();
    const lost = hostError("Network connection lost.", { retryable: true });
    let calls = 0;
    const stub = cloudflareStub(async () => {
      calls++;
      throw lost;
    });
    const session = await openCloudflareSession(stub);

    const result = session.exec("probe");
    const rejection = expect(result).rejects.toMatchObject({ cause: lost, retryable: true });
    await vi.runAllTimersAsync();
    await rejection;
    expect(calls).toBe(1);
  });

  it("bounds Cloudflare operations with a deadline", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const stub = cloudflareStub(async () => {
      calls++;
      return await new Promise<never>(() => {});
    });
    const session = await openCloudflareSession(stub);

    const result = session.exec("probe");
    const rejection = expect(result).rejects.toThrow("exec timed out after 180000ms");
    await vi.runAllTimersAsync();
    await rejection;
    expect(calls).toBe(1);
  });

  it("honors caller Cloudflare execution timeouts beyond the transport default", async () => {
    vi.useFakeTimers();
    let receivedTimeout: number | undefined;
    const stub = cloudflareStub(async (_command, options) => {
      receivedTimeout = options?.timeout;
      await new Promise(resolve => setTimeout(resolve, 200_000));
      return { exitCode: 0, stderr: "", stdout: "complete", success: true };
    });
    const session = await openCloudflareSession(stub);
    const settled = vi.fn();

    const result = session.exec("long-analysis", [], { timeout: 600_000 });
    void result.then(value => settled({ value }), error => settled({ error }));
    await vi.advanceTimersByTimeAsync(180_000);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(result).resolves.toMatchObject({ code: 0, stdout: "complete" });
    expect(receivedTimeout).toBe(600_000);
  });

  it("cancels only the aborted Cloudflare command, not the Sandbox", async () => {
    const execIds: Array<string | undefined> = [];
    const finished = deferred();
    const stub = cloudflareStub(async (_command, options) => {
      execIds.push(options?.id);
      await finished.promise;
      return { exitCode: 137, stderr: "", stdout: "", success: false };
    });
    const destroy = vi.fn(async () => {});
    stub.destroy = destroy;
    stub.cancelExec = vi.fn(async () => finished.resolve());
    const session = await openCloudflareSession(stub);
    const controller = new AbortController();

    const result = session.exec("probe", [], { signal: controller.signal });
    await vi.waitFor(() => expect(execIds).toHaveLength(1));
    controller.abort(new Error("cancel exec"));

    await expect(result).rejects.toThrow("cancel exec");
    await vi.waitFor(() => expect(stub.cancelExec).toHaveBeenCalledWith(execIds[0]));
    expect(execIds[0]).toEqual(expect.any(String));
    expect(destroy).not.toHaveBeenCalled();
    await expect(session.fs.exists("/workspace")).resolves.toBe(false);
    await session.close();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("rejects Cloudflare file reads when cancellation aborts an in-flight request", async () => {
    const stub = cloudflareStub();
    const destroy = vi.fn(async () => {});
    stub.destroy = destroy;
    let reads = 0;
    stub.readFile = async () => {
      reads++;
      if (reads === 1) return await new Promise<never>(() => {});
      return { content: btoa("still open"), success: true };
    };
    const session = await openCloudflareSession(stub);
    const controller = new AbortController();
    const reason = new Error("cancel read");

    const result = session.fs.readFile("/workspace/output", { signal: controller.signal });
    controller.abort(reason);

    await expect(result).rejects.toBe(reason);
    await expect(session.fs.readFile("/workspace/output")).resolves.toEqual(new TextEncoder().encode("still open"));
    expect(destroy).not.toHaveBeenCalled();
  });

  it("kills a Vercel process when its spawn signal aborts and forwards kill signals", async () => {
    const signals: unknown[] = [];
    let exit!: (code: number) => void;
    const command = vercelCommand("");
    command.wait = async () => await new Promise(resolve => exit = code => resolve({ exitCode: code }));
    command.kill = async (signal) => {
      signals.push(signal);
      exit(137);
    };
    const instance = vercelInstance();
    instance.runCommand = async options => options.args?.[1] === "provider" ? command : vercelCommand("");
    const session = await openVercelSession(instance);
    const controller = new AbortController();
    const reason = new Error("cancel spawn");

    const child = await session.spawn!("provider", [], { signal: controller.signal });
    controller.abort(reason);
    await expect(child.wait()).rejects.toBe(reason);
    expect(signals).toEqual(["SIGKILL"]);

    const other = await session.spawn!("provider");
    await other.kill("int");
    await other.kill("9");
    await expect(other.kill("USR1")).rejects.toMatchObject({ code: "SANDBOX_R0165" });
    expect(signals).toEqual(["SIGKILL", "SIGINT", 9]);
    await session.close();
  });

  it("passes cancellation through Vercel provisioning", async () => {
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    const sandbox = await resolveSandbox({
      runtime: createVercelRuntime({
        async create(options) {
          received = options.signal;
          return await new Promise<VercelSandboxInstance>((_resolve, reject) => options.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true }));
        },
      }),
    }, {});

    const opened = sandbox.open({ signal: controller.signal });
    await vi.waitFor(() => expect(received).toBe(controller.signal));
    controller.abort(new Error("cancel provisioning"));
    await expect(opened).rejects.toThrow("cancel provisioning");
    expect(received).toBe(controller.signal);
  });

  it("preserves initialization and cleanup failures", async () => {
    const instance = vercelInstance();
    instance.stop = async () => {
      throw new Error("provider cleanup failed");
    };
    const sandbox = await resolveSandbox({
      runtime: createVercelRuntime({ create: async () => instance }),
    }, {});

    let failure: unknown;
    try {
      await sandbox.open({
        async initialize() {
          throw new Error("initialization failed");
        },
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([
      expect.objectContaining({ message: "initialization failed" }),
      expect.objectContaining({ message: "provider cleanup failed" }),
    ]);
    expect((failure as AggregateError).message).toContain("initialization failed");
    expect((failure as AggregateError).message).toContain("provider cleanup failed");
  });

  it.each([
    [undefined, "unrestricted"],
    ["allow-all" as const, "unrestricted"],
    ["deny-all" as const, "none"],
    [{ allow: ["api.example.com"] }, "restricted"],
    [{ allow: ["*"] }, "unrestricted"],
    [{ allow: { "*": [] } }, "unrestricted"],
    [{ allow: ["*"], subnets: { deny: ["10.0.0.0/8"] } }, "restricted"],
    [{}, "unknown"],
    [{ allow: [] }, "unknown"],
    [{ subnets: {} }, "unknown"],
    [{ subnets: { deny: ["10.0.0.0/8"] } }, "restricted"],
  ])("declares Vercel network authority for %j", async (networkPolicy, network) => {
    const sandbox = await resolveSandbox({
      runtime: createVercelRuntime({
        create: async () => vercelInstance(),
        ...(networkPolicy === undefined ? {} : { networkPolicy }),
      }),
    }, {});

    expect(sandbox.plan.executionAuthority).toMatchObject({
      filesystem: { access: "read-write", scope: "sandbox" },
      isolation: "microvm",
      network,
      processes: "arbitrary",
    });
  });

  it.each([
    [{}, "node24"],
    [{ runtime: "node22" }, "node22"],
    [{ source: { type: "git", url: "https://github.com/vite-hub/vitehub.git" } }, "node24"],
    [{ source: { snapshotId: "snap_123", type: "snapshot" } }, undefined],
  ] as const)("sends the Vercel runtime only when the source has none for %j", async (options, runtime) => {
    const create = vi.fn(async (_options: VercelSandboxCreateOptions) => vercelInstance());
    const sandbox = await resolveSandbox({ runtime: createVercelRuntime({ ...options, create }) }, {});
    await (await sandbox.open()).close();

    if (runtime === undefined) expect(create.mock.calls[0]![0]).not.toHaveProperty("runtime");
    else expect(create.mock.calls[0]![0]).toMatchObject({ runtime });
  });

  it("does not infer unrestricted network access from an inherited wildcard", async () => {
    const allow = Object.create({ "*": [] }) as Record<string, readonly unknown[]>;
    const sandbox = await resolveSandbox({
      runtime: createVercelRuntime({
        create: async () => vercelInstance(),
        networkPolicy: { allow },
      }),
    }, {});

    expect(sandbox.plan.executionAuthority.network).toBe("unknown");
  });

  it.each([
    Object.create({ allow: ["*"] }) as Exclude<VercelSandboxNetworkPolicy, string>,
    Object.create({ subnets: { deny: ["10.0.0.0/8"] } }) as Exclude<VercelSandboxNetworkPolicy, string>,
    { allow: Object.setPrototypeOf(Object.assign([], { length: 1 }), { 0: "*" }) },
    { allow: Object.assign([], { length: 1 }) },
    { subnets: { allow: Object.assign([], { length: 1 }) } },
    { subnets: { deny: Object.assign([], { length: 1 }) } },
  ])("does not infer Vercel network authority from inherited policy members", async networkPolicy => {
    const sandbox = await resolveSandbox({
      runtime: createVercelRuntime({
        create: async () => vercelInstance(),
        networkPolicy,
      }),
    }, {});

    expect(sandbox.plan.executionAuthority.network).toBe("unknown");
  });

  it("keeps Cloudflare network authority explicit when the namespace policy is opaque", async () => {
    const stub = cloudflareStub();
    const sandbox = await resolveSandbox({
      runtime: createCloudflareRuntime({ getSandbox: () => stub, namespace: cloudflareNamespace(stub) }),
    }, {});

    expect(sandbox.plan.executionAuthority).toMatchObject({
      filesystem: { access: "read-write", scope: "sandbox" },
      isolation: "container",
      network: "unknown",
      processes: "arbitrary",
    });
  });

  it("does not advertise undeclared Vercel ports", async () => {
    const session = await openVercelSession();
    expect(session.ports).toBeUndefined();
  });

  it("distinguishes missing Vercel files from filesystem failures", async () => {
    const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
    let accessFailure = missing;
    let readFailure = missing;
    const access = vi.fn(async () => { throw accessFailure; });
    const instance = vercelInstance();
    instance.fs = {
      access,
      async mkdir() {},
      async readFile() { throw readFailure; },
      async readdir() { return []; },
      async rename() {},
      async rm() {},
      async stat() { throw missing; },
      async writeFile() {},
    };
    const session = await openVercelSession(instance);

    await expect(session.fs.exists("/workspace/missing.txt")).resolves.toBe(false);
    await expect(session.fs.readFile("/workspace/missing.txt")).resolves.toBeNull();

    const deniedAccess = Object.assign(new Error("permission denied"), { code: "EACCES" });
    accessFailure = deniedAccess;
    await expect(session.fs.exists("/workspace/private.txt")).rejects.toBe(deniedAccess);

    const deniedRead = Object.assign(new Error("read denied"), { code: "EACCES" });
    readFailure = deniedRead;
    const accessCalls = access.mock.calls.length;
    await expect(session.fs.readFile("/workspace/private.txt")).rejects.toBe(deniedRead);
    expect(access).toHaveBeenCalledTimes(accessCalls);
  });

  it("recognizes cross-realm missing Vercel files", async () => {
    const missing = runInNewContext("Object.assign(new Error('missing'), { code: 'ENOENT' })") as Error & { code: string };
    const instance = vercelInstance();
    instance.fs = {
      async access() { throw missing; },
      async mkdir() {},
      async readFile() { throw missing; },
      async readdir() { return []; },
      async rename() {},
      async rm() {},
      async stat() { throw missing; },
      async writeFile() {},
    };
    const session = await openVercelSession(instance);

    await expect(session.fs.exists("/workspace/missing.txt")).resolves.toBe(false);
    await expect(session.fs.readFile("/workspace/missing.txt")).resolves.toBeNull();
  });

  it("lists Vercel files with bounded concurrent lstat calls and skips excluded subtrees", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const readdirCalls: string[] = [];
    const lstatCalls: string[] = [];
    const fileNames = Array.from({ length: 32 }, (_, index) => `file-${String(index).padStart(2, "0")}.txt`);
    const instance = vercelInstance();
    instance.fs = {
      async lstat(path) {
        lstatCalls.push(path);
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise(resolve => setTimeout(resolve, 5));
        inFlight--;
        const isDir = path === "/workspace/sub" || path === "/workspace/excluded";
        return {
          isDirectory: () => isDir,
          isFile: () => !isDir,
          isSymbolicLink: () => false,
          size: isDir ? 0 : 12,
        };
      },
      async mkdir() {},
      async readFile() { return new Uint8Array(); },
      async readdir(path) {
        readdirCalls.push(path);
        if (path === "/workspace") return ["excluded", "sub", ...fileNames];
        if (path === "/workspace/sub") return ["child.txt"];
        return [];
      },
      async rename() {},
      async rm() {},
      async stat() {
        return { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: 12 };
      },
      async writeFile() {},
    };
    const session = await openVercelSession(instance);
    const listed = await session.fs.list("/workspace", {
      exclude: ["/workspace/excluded"],
      recursive: true,
    });

    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(16);
    expect(readdirCalls).toEqual(["/workspace", "/workspace/sub"]);
    expect(lstatCalls).not.toContain("/workspace/excluded");
    expect(listed).toHaveLength(34);
    expect(listed.map(entry => entry.path)).toContain("/workspace/sub/child.txt");
  });

  it("stats a single Vercel file in 1 RPC without listing sibling entries", async () => {
    const readdir = vi.fn(async () => Array.from({ length: 100 }, (_, i) => `file-${i}.ts`));
    const lstat = vi.fn(async (path: string) => {
      if (path === "/workspace/target.ts")
        return { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: 42 };
      if (path === "/workspace/dir")
        return { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, size: 4096 };
      if (path === "/workspace/link")
        return { isDirectory: () => false, isFile: () => false, isSymbolicLink: () => true, size: 16 };
      if (path === "/workspace/target.ts/child")
        throw Object.assign(new Error("not a directory"), { code: "ENOTDIR" });
      if (path === "/workspace/denied.ts")
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    });
    const instance = vercelInstance();
    instance.fs = {
      lstat,
      async mkdir() {},
      async readFile() { return new Uint8Array(); },
      readdir,
      async rename() {},
      async rm() {},
      async stat(path) { return await lstat(path); },
      async writeFile() {},
    };
    const sandbox = useSandbox(undefined, {
      driver: { kind: "vercel", create: async () => instance },
    });
    onTestFinished(() => sandbox.close());

    expect(await sandbox.fs.stat("/workspace/target.ts")).toEqual([undefined, { path: "/workspace/target.ts", size: 42, type: "file" }]);
    expect(readdir).not.toHaveBeenCalled();
    expect(lstat).toHaveBeenCalledTimes(1);
    expect(lstat).toHaveBeenCalledWith("/workspace/target.ts", { signal: undefined });

    expect(await sandbox.fs.stat("/workspace/dir")).toEqual([undefined, { path: "/workspace/dir", size: 0, type: "directory" }]);
    expect(await sandbox.fs.stat("/workspace/link")).toEqual([undefined, { path: "/workspace/link", size: 0, type: "symlink" }]);
    expect((await sandbox.fs.stat("/workspace/missing.ts"))[0]?.code).toBe("SANDBOX_FILE_NOT_FOUND");
    expect((await sandbox.fs.stat("/workspace/target.ts/child"))[0]?.code).toBe("SANDBOX_FILE_NOT_FOUND");
    expect((await sandbox.fs.stat("/workspace/denied.ts"))[0]?.code).toBe("SANDBOX_FILE_FAILED");
    expect(readdir).not.toHaveBeenCalled();
  });

  it("recognizes cross-realm ENOENT and ENOTDIR in Vercel statFile and falls back to command stat without fs", async () => {
    const missing = runInNewContext("Object.assign(new Error('missing'), { code: 'ENOENT' })") as Error & { code: string };
    const notDir = runInNewContext("Object.assign(new Error('not dir'), { code: 'ENOTDIR' })") as Error & { code: string };
    const instance = vercelInstance();
    instance.fs = {
      async lstat(path) { throw path.includes("notdir") ? notDir : missing; },
      async mkdir() {},
      async readFile() { throw missing; },
      async readdir() { return []; },
      async rename() {},
      async rm() {},
      async stat() { throw missing; },
      async writeFile() {},
    };
    const session = await openVercelSession(instance);
    await expect(session.fs.stat!("/workspace/missing.txt")).resolves.toBeNull();
    await expect(session.fs.stat!("/workspace/notdir/child")).resolves.toBeNull();

    const commands: string[] = [];
    const shellOnly = vercelInstance({
      async runCommand(options) {
        const command = options.args?.[1] ?? "";
        commands.push(command);
        if (command.includes("/workspace/hello.txt")) {
          return vercelCommand("f\t5\t/workspace/hello.txt\0");
        }
        return vercelCommand("", { async wait() { return { exitCode: 3 }; } });
      },
    });
    const shellSession = await openVercelSession(shellOnly);
    await expect(shellSession.fs.stat!("/workspace/hello.txt")).resolves.toEqual({
      path: "/workspace/hello.txt",
      size: 5,
      type: "file",
    });
    await expect(shellSession.fs.stat!("/workspace/absent.txt")).resolves.toBeNull();
    expect(commands.some(command => command.includes("find -P '/workspace/hello.txt' -maxdepth 0"))).toBe(true);
  });

  it("stats a single Cloudflare file directly via command without listing the parent", async () => {
    const commands: string[] = [];
    const listFiles = vi.fn(async () => ({ files: [] }));
    const stub = cloudflareStub(async (command) => {
      commands.push(command);
      if (command.includes("/workspace/file.ts")) {
        return { exitCode: 0, stderr: "", stdout: "f\t18\t/workspace/file.ts\0", success: true };
      }
      return { exitCode: 3, stderr: "", stdout: "", success: false };
    }, { listFiles });
    const session = await openCloudflareSession(stub);
    await expect(session.fs.stat!("/workspace/file.ts")).resolves.toEqual({
      path: "/workspace/file.ts",
      size: 18,
      type: "file",
    });
    await expect(session.fs.stat!("/workspace/missing.ts")).resolves.toBeNull();
    expect(listFiles).not.toHaveBeenCalled();
    expect(commands.some(command => command.includes("find -P '/workspace/file.ts' -maxdepth 0"))).toBe(true);
  });
});

function hostError(message: string, flags: { overloaded?: boolean; retryable?: boolean }) {
  return Object.assign(new Error(message), flags);
}

async function spawnVercelCommand(command: VercelSandboxCommand) {
  const instance = vercelInstance();
  instance.runCommand = async options => options.args?.[1] === "provider" ? command : vercelCommand("");
  const session = await openVercelSession(instance);
  return { child: await session.spawn!("provider"), session };
}
