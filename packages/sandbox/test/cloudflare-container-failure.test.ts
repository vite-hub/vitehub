import { afterEach, expect, it, vi } from "vitest";

import { sandboxErrorDiagnostics } from "../src/error-diagnostics.ts";
import { createCloudflareSandboxDurableObject, type CloudflareContainer } from "../src/internal/cloudflare-durable-object.ts";
import { canRetryCloudflareRequest, readCloudflareFailure } from "../src/internal/cloudflare-failure.ts";
import { withCloudflareRequest } from "../src/internal/cloudflare-transport.ts";
import { toSandboxTaskError } from "../src/task/runtime/error-normalization.ts";

afterEach(() => vi.useRealTimers());

class FakeDurableObject {
  constructor(readonly ctx: unknown, readonly env: unknown) {}
}

function containerThatStopsWhileStarting() {
  let failStart!: (error: Error) => void;
  const nextFailure = () => {
    const failure = new Promise<never>((_, reject) => { failStart = reject; });
    void failure.catch(() => undefined);
    return failure;
  };
  let failed = nextFailure();
  const container: CloudflareContainer & { starts: number } = {
    running: false,
    starts: 0,
    async destroy() {},
    async exec() {
      await failed.catch(() => undefined);
      throw new Error("exec() cannot be called on a container that is not running.");
    },
    monitor: () => failed,
    async setInactivityTimeout() {},
    start() {
      failed = nextFailure();
      this.starts++;
      (this as { running: boolean }).running = true;
      setTimeout(() => {
        (this as { running: boolean }).running = false;
        failStart(new Error("Container failed to start"));
      }, 20);
    },
  };
  return container;
}

function sandboxObject(container: CloudflareContainer | undefined) {
  const Implementation = createCloudflareSandboxDurableObject({
    DurableObject: FakeDurableObject,
    Files: class {} as never,
    outboundEntrypoint: "SandboxOutbound",
    SandboxFileError: { is: (_cause: unknown): _cause is Error & { code: string } => false },
  });
  return new Implementation({ container, exports: { SandboxOutbound: () => ({}) }, id: { toString: () => "id" }, storage: { get: async () => undefined, put: async () => {} } }, {});
}

function readyContainer() {
  return {
    running: false,
    starts: 0,
    async destroy() { this.running = false; },
    async exec() {
      if (!this.running) throw new Error("exec() cannot be called on a container that is not running.");
      return {
        exitCode: Promise.resolve(0),
        stderr: null,
        stdin: null,
        stdout: null,
        kill() {},
        async output() { return { exitCode: 0, stderr: new ArrayBuffer(0), stdout: new ArrayBuffer(0) }; },
      };
    },
    async setInactivityTimeout() {},
    start() { this.starts++; this.running = true; },
  };
}

it("retries when Cloudflare has no capacity for the first start", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "setInterval"] });
  const container = readyContainer();
  const capacity = new Error("there is no container instance that can be provided to this durable object");
  const exec = container.exec.bind(container);
  const start = container.start.bind(container);
  const monitor = vi.fn(async () => {
    if (!container.running) throw capacity;
  });
  const object = sandboxObject(Object.assign(container, {
    exec: vi.fn(exec).mockImplementationOnce(() => new Promise<never>(() => {})),
    monitor,
    start() {
      start();
      if (container.starts === 1) setTimeout(() => { container.running = false; }, 20);
    },
  }));
  const run = vi.fn(() => object.exec("echo hi"));
  const result = withCloudflareRequest("exec", { idempotent: false, timeout: 15_000 }, run).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await result).toMatchObject({ success: true });
  expect(run).toHaveBeenCalledTimes(2);
  expect(monitor).toHaveBeenCalledOnce();
  expect(container.starts).toBe(2);
});

it("uses the Bash builtin to probe a custom image", async () => {
  const container = readyContainer();
  const run = container.exec.bind(container);
  const exec = vi.fn(async (command: string[]) => {
    if (command[0] !== "/bin/bash") throw new Error("executable not found");
    return await run();
  });
  const object = sandboxObject(Object.assign(container, { exec }));
  await expect(object.exec("echo hi")).resolves.toMatchObject({ success: true });
  expect(exec.mock.calls[0]?.[0]).toEqual(["/bin/bash", "-c", "true"]);
});

it("does not leave a monitor running after a successful start", async () => {
  const monitor = vi.fn(() => new Promise<void>(() => {}));
  const object = sandboxObject(Object.assign(readyContainer(), { monitor }));

  await expect(object.exec("echo hi")).resolves.toMatchObject({ success: true });
  expect(monitor).not.toHaveBeenCalled();
});

it("can start again immediately after destroy() interrupts allowlist setup", async () => {
  let release!: () => void;
  const container = Object.assign(readyContainer(), {
    interceptOutboundHttp: vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; })),
    async interceptOutboundHttps() {},
  });
  const object = sandboxObject(container);
  await object.configure({ networkPolicy: { allow: ["example.com"] } });

  const pending = object.exec("echo hi").catch((error: unknown) => error);
  await vi.waitFor(() => expect(release).toBeDefined());
  await object.destroy();
  release();
  expect(await pending).toBeInstanceOf(Error);
  expect(await pending).not.toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED" });
  await expect(object.exec("echo hi")).resolves.toMatchObject({ success: true });
  expect(container.starts).toBe(2);
});

it("fails a Container that does not start with its code, and fails the next call at once", async () => {
  const container = containerThatStopsWhileStarting();
  const object = sandboxObject(container);

  await expect(object.exec("echo hi")).rejects.toMatchObject({
    code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED",
    data: { detail: "Container failed to start", retryable: false },
    fix: expect.stringContaining("rootful Docker"),
  });
  const started = Date.now();
  await expect(object.mkdir("/workspace/a")).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED" });
  expect(Date.now() - started).toBeLessThan(10);
  expect(container.starts).toBe(1);
});

it("starts the Container again after the start failure expires", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  const container = containerThatStopsWhileStarting();
  const object = sandboxObject(container);
  const first = expect(object.exec("echo hi")).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED" });
  await vi.advanceTimersByTimeAsync(20);
  await first;

  vi.setSystemTime(Date.now() + 30_001);
  const retry = object.exec("echo hi").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(20);
  expect(await retry).toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED" });
  expect(container.starts).toBe(2);
});

it("reports a stopped Container when Cloudflare has no failure detail", async () => {
  vi.useFakeTimers();
  const container = readyContainer();
  const start = container.start.bind(container);
  const object = sandboxObject(Object.assign(container, {
    exec: () => new Promise<never>(() => {}),
    start() {
      start();
      setTimeout(() => { container.running = false; }, 20);
    },
  }));

  const result = expect(object.exec("echo hi")).rejects.toMatchObject({
    code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED",
    data: { detail: "The Sandbox Container stopped before it ran a command.", retryable: false },
  });
  await vi.advanceTimersByTimeAsync(1_000);
  await result;
  expect(vi.getTimerCount()).toBe(0);
});

it("answers a slow start with a cold-start error that the client retries, and the retry waits for the same start", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  const container = containerThatStopsWhileStarting();
  container.start = function () { this.starts++; (this as { running: boolean }).running = true; };
  const object = sandboxObject(container);

  const first = object.exec("echo hi").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await first).toMatchObject({ message: expect.stringMatching(/is starting\. Retry in a moment/) });
  expect(canRetryCloudflareRequest(readCloudflareFailure(await first), false)).toBe(true);

  const retry = object.exec("echo hi").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(10_000);
  await retry;
  expect(container.starts).toBe(1);
});

it("does not report a failed start when destroy() stops the starting Container", async () => {
  const container = containerThatStopsWhileStarting();
  container.start = function () { this.starts++; (this as { running: boolean }).running = true; };
  container.destroy = async function () { (this as { running: boolean }).running = false; };
  let stop!: (error: Error) => void;
  container.exec = () => new Promise((_, reject) => { stop = reject; });
  const object = sandboxObject(container);

  const pending = object.exec("echo hi").catch((error: unknown) => error);
  await vi.waitFor(() => expect(stop).toBeDefined());
  await object.destroy();
  stop(new Error("exec() cannot be called on a container that is not running."));
  expect(await pending).not.toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED" });

  container.exec = async () => ({ exitCode: Promise.resolve(0) }) as never;
  await object.exec("true").catch(() => undefined);
  expect(container.starts).toBe(2);
});

it("reads the Container code from `name: message` when Durable Object RPC drops the error properties", async () => {
  const remote = new Error("SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED: [vitehub] The Sandbox Container failed to start: Container failed to start");
  const run = vi.fn(async () => { throw remote; });
  const error = await withCloudflareRequest("mkdir", { idempotent: true, timeout: 1_000 }, run).catch((value: unknown) => value);
  expect(run).toHaveBeenCalledTimes(1);
  expect(error).toMatchObject({ cause: remote, code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED", data: { detail: "Container failed to start" } });
  expect(toSandboxTaskError(new Error("SANDBOX_CLOUDFLARE_CONTAINER_MISSING: The Sandbox Durable Object has no Container."))).toMatchObject({ code: "SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING" });
});

it("throws a missing or failed Container at once, without the R0088 wrapper or a retry", async () => {
  for (const error of [
    sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_CONTAINER_MISSING(),
    sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED({ detail: "Container failed to start" }),
  ]) {
    const run = vi.fn(async () => { throw error; });
    await expect(withCloudflareRequest("read", { idempotent: true, timeout: 1_000 }, run)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
  }
});

it("keeps the Container code through the init AggregateError and Sandbox Task normalization", () => {
  const remote = Object.assign(new Error("The Sandbox Durable Object has no Container. Add a containers entry for its class in wrangler.json."), { code: "SANDBOX_CLOUDFLARE_CONTAINER_MISSING", remote: true });
  const init = new AggregateError([remote, new Error("cleanup failed")], "[vitehub] cloudflare Sandbox initialization failed", { cause: remote });

  expect(toSandboxTaskError(init)).toMatchObject({
    code: "SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING",
    details: { provider: "cloudflare" },
    cause: { cause: init, code: "SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING", fix: expect.stringContaining("--enable-containers=false") },
  });

  const failed = Object.assign(new Error("[vitehub] The Sandbox Container failed to start: Container failed to start"), {
    code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED",
    data: { detail: "Container failed to start", retryable: false },
  });
  expect(toSandboxTaskError(sandboxErrorDiagnostics.SANDBOX_R0088({ message: "wrapped", cause: failed, retryable: undefined }))).toMatchObject({
    code: "SANDBOX_TASK_CLOUDFLARE_CONTAINER_START_FAILED",
    message: expect.stringContaining("Container failed to start"),
    cause: { data: { detail: "Container failed to start" }, fix: expect.stringContaining("rootful Docker") },
  });
});

it("check() answers without starting the Container, and reports a recent start failure", async () => {
  const container = containerThatStopsWhileStarting();
  const object = sandboxObject(container);
  await expect(object.check()).resolves.toBeUndefined();
  expect(container.starts).toBe(0);

  await expect(object.exec("echo hi")).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED" });
  await expect(object.check()).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED" });
  await expect(object.check(false)).resolves.toBeUndefined();
  await expect(sandboxObject(undefined).check(false)).rejects.toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_MISSING" });
});
