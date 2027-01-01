import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it, onTestFinished } from "vitest";

import { openTrustedHost } from "./support/sandbox.ts";
import { tempRoot } from "./support/temp-root.ts";
import { resolveSandbox } from "../src/internal/resolve.ts";
import { createSandboxSession, failureMessage, type RuntimeSession } from "../src/internal/session.ts";
import { createTrustedHostRuntime } from "../src/internal/trusted-host.ts";

describe("failureMessage", () => {
  it("formats errors from either realm and converts non-errors to strings", () => {
    expect(failureMessage(new TypeError("failed"))).toBe("failed");
    expect(failureMessage(new TypeError())).toBe("TypeError");
    expect(failureMessage(runInNewContext('new TypeError("failed")'))).toBe("failed");
    expect(failureMessage(runInNewContext("new TypeError()"))).toBe("TypeError");
    expect(failureMessage(42)).toBe("42");
  });
});

describe("SandboxSession", () => {
  it("rejects runtimes that do not declare execution authority", async () => {
    await expect(resolveSandbox({
      runtime: {
        name: "opaque",
        async open() { throw new Error("unreachable") },
        async prepare({ identity }) {
          return {
            cache: { state: "disposable" },
            environment: { env: {} },
            identity,
            requirements: [],
            runtime: "opaque",
            workspace: { state: "disposable", workDir: "." },
          } as never
        },
      },
    }, {})).rejects.toThrow("must declare executionAuthority")
  })

  it("provides one binary-safe file contract", async () => {
    const session = await openTrustedHost();
    await session.fs.mkdir("workspace/nested", { recursive: true });
    await session.fs.writeFile("workspace/nested/data.bin", new Uint8Array([0, 1, 127, 255]));

    await expect(session.fs.exists("workspace/nested/data.bin")).resolves.toBe(true);
    await expect(session.fs.readFile("workspace/nested/data.bin")).resolves.toEqual(
      new Uint8Array([0, 1, 127, 255]),
    );
    await expect(session.fs.list("workspace", { recursive: true })).resolves.toEqual([
      { path: "workspace/nested", size: undefined, type: "directory" },
      { path: "workspace/nested/data.bin", size: 4, type: "file" },
    ]);
    await expect(
      session.fs.list("workspace", { exclude: ["/"], recursive: true }),
    ).resolves.toEqual([]);

    await session.fs.rename?.("workspace/nested/data.bin", "workspace/data.bin");
    await session.fs.rm("workspace/nested");
    await expect(session.fs.exists("workspace/data.bin")).resolves.toBe(true);
    await session.fs.rm("workspace", { recursive: true });
    await expect(session.fs.exists("workspace")).resolves.toBe(false);
  });

  it("executes with explicit cwd, environment, timeout, and cancellation", async () => {
    const session = await openTrustedHost();
    await expect(
      session.exec(
        process.execPath,
        ["-e", "process.stdout.write(`${process.cwd()}|${process.env.SANDBOX_VALUE}`)"],
        { cwd: session.cwd, env: { SANDBOX_VALUE: "ready" } },
      ),
    ).resolves.toMatchObject({
      code: 0,
      ok: true,
      stdout: `${session.cwd}|ready`,
    });

    await expect(
      session.exec(process.execPath, ["-e", "setTimeout(() => {}, 10_000)"], { timeout: 20 }),
    ).rejects.toThrow();

    await expect(
      session.exec("sh", ["-c", `trap '' TERM; sleep 600`], { timeout: 20 }),
    ).rejects.toThrow();

    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(session.exec("true", [], { signal: controller.signal })).rejects.toThrow(
      "cancelled",
    );
  });

  it("uses an authoritative workspace as the public and default cwd", async () => {
    const workspace = await tempRoot("vitehub-sandbox-workspace-");
    await writeFile(join(workspace, "package.json"), "{}");
    const session = await openTrustedHost({ cwd: workspace });
    expect(await realpath(session.cwd)).toBe(await realpath(workspace));
    await expect(session.exec("test", ["-f", "package.json"])).resolves.toMatchObject({
      code: 0,
      ok: true,
    });
  });

  it("advertises optional process and port capabilities and closes idempotently", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const controller = new AbortController();
    const session = await sandbox.open({ id: "session-id", signal: controller.signal });

    expect(session.id).toBe("session-id");
    expect(session.spawn).toBeTypeOf("function");
    expect(session.ports).toBeDefined();
    await expect(session.ports!.expose(4321)).resolves.toEqual(
      new URL("http://127.0.0.1:4321"),
    );

    const processHandle = await session.spawn!(process.execPath, ["-e", "process.stdout.write('ok')"]);
    await expect(new Response(processHandle.stdout).text()).resolves.toBe("ok");
    await expect(processHandle.wait()).resolves.toEqual({ code: 0 });

    controller.abort(new Error("cancelled"));
    await expect(session.ports!.expose(4321)).rejects.toThrow("cancelled");

    await session.close();
    await session.close();
    await expect(session.fs.exists("workspace")).rejects.toThrow("Sandbox session is closed");
    await expect(session.ports!.expose(4321)).rejects.toThrow("Sandbox session is closed");
    await expect(session.spawn!("true")).rejects.toThrow("Sandbox session is closed");
  });

  it("copies Workspace files eight at a time by default", async () => {
    const session = await openTrustedHost();
    expect(session.materializationConcurrency).toBe(8);
    await session.close();
  });

  it("streams stdin to spawned processes", async () => {
    const session = await openTrustedHost();
    const child = await session.spawn!(process.execPath, [
      "-e",
      "let text = ''; process.stdin.on('data', chunk => text += chunk); process.stdin.on('end', () => process.stdout.write(text.toUpperCase()))",
    ]);
    const stdin = child.stdin;
    expect(stdin).toBeDefined();
    const writer = stdin!.getWriter();
    await writer.write(new TextEncoder().encode("first\n"));
    await writer.write(new TextEncoder().encode("second\n"));
    await writer.close();

    await expect(new Response(child.stdout).text()).resolves.toBe("FIRST\nSECOND\n");
    await expect(child.wait()).resolves.toEqual({ code: 0 });
  });

  it("rolls back newly initialized state when initialization fails", async () => {
    let seeds = 0;
    const stateRoot = await tempRoot("vitehub-sandbox-state-");
    const sandbox = await resolveSandbox(
      {
        home: {
          state: {
            ".acme": {
              key: "sandbox-session-initialize",
              seed: { "value.txt": { contents: () => String(++seeds) } },
            },
          },
        },
        runtime: createTrustedHostRuntime({ stateRoot }),
      },
      {},
    );

    await expect(
      sandbox.open({
        async initialize() {
          throw new Error("initialization failed");
        },
      }),
    ).rejects.toThrow("initialization failed");

    const session = await sandbox.open();
    onTestFinished(() => session.close());
    const result = await session.exec('cat "$HOME/.acme/value.txt"');
    expect(result.stdout).toBe("2");
  });

  it("delegates recursive excluded listings in one call when the runtime supports exclude", async () => {
    const calls: Array<{ exclude?: readonly string[]; path: string; recursive?: boolean }> = [];
    const runtime: RuntimeSession = {
      defaultWorkingDirectory: "/workspace",
      id: "native-exclude",
      supportsListExclude: true,
      async existsFile() { return true; },
      async listFiles(options) {
        calls.push({ exclude: options.exclude, path: options.path, recursive: options.recursive });
        return [
          { path: "/workspace/keep.txt", size: 4, type: "file" },
          { path: "/workspace/excluded/ignored.txt", size: 4, type: "file" },
        ];
      },
      async makeDirectory() {},
      async readBinaryFile() { return null; },
      async removeFile() {},
      async run() { return { exitCode: 0, stderr: "", stdout: "" }; },
      async stop() {},
      async writeBinaryFile() {},
    };
    const session = createSandboxSession(runtime, {
      executionAuthority: { filesystem: { mode: "isolated" }, network: "none", runtime: "container" },
    } as never);

    const listed = await session.fs.list("/workspace", {
      exclude: ["/workspace/excluded/", "/workspace/excluded"],
      recursive: true,
    });
    expect(calls).toEqual([{
      exclude: ["/workspace/excluded"],
      path: "/workspace",
      recursive: true,
    }]);
    expect(listed).toEqual([{ path: "/workspace/keep.txt", size: 4, type: "file" }]);
  });

  it("walks fallback recursive excluded listings with bounded concurrency and propagates errors", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const listedPaths: string[] = [];
    const tree = new Map<string, Array<{ path: string; size?: number; type: "directory" | "file" }>>();
    const rootChildren: Array<{ path: string; size?: number; type: "directory" | "file" }> = [
      { path: "/workspace/.git", type: "directory" },
    ];
    for (let index = 0; index < 12; index++) {
      const dir = `/workspace/dir-${String(index).padStart(2, "0")}`;
      rootChildren.push({ path: dir, type: "directory" });
      tree.set(dir, [{ path: `${dir}/file.txt`, size: 3, type: "file" }]);
    }
    tree.set("/workspace", rootChildren);

    let failDirectory: string | undefined;
    const failure = new Error("directory read failed");
    const runtime: RuntimeSession = {
      defaultWorkingDirectory: "/workspace",
      id: "fallback-bfs",
      inspectionConcurrency: 4,
      async existsFile() { return true; },
      async listFiles({ path }) {
        listedPaths.push(path);
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise(resolve => setTimeout(resolve, 5));
        inFlight--;
        if (path === failDirectory) throw failure;
        return tree.get(path) ?? [];
      },
      async makeDirectory() {},
      async readBinaryFile() { return null; },
      async removeFile() {},
      async run() { return { exitCode: 0, stderr: "", stdout: "" }; },
      async stop() {},
      async writeBinaryFile() {},
    };
    const session = createSandboxSession(runtime, {
      executionAuthority: { filesystem: { mode: "isolated" }, network: "none", runtime: "custom" },
    } as never);

    const listed = await session.fs.list("/workspace", {
      exclude: ["/workspace/.git/"],
      recursive: true,
    });
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(listedPaths).not.toContain("/workspace/.git");
    expect(listed).toHaveLength(24);
    expect(listed.map(entry => entry.path)).toEqual(listed.map(entry => entry.path).toSorted((a, b) => a.localeCompare(b)));

    listedPaths.length = 0;
    failDirectory = "/workspace/dir-02";
    await expect(session.fs.list("/workspace", {
      exclude: ["/workspace/.git"],
      recursive: true,
    })).rejects.toBe(failure);
    expect(listedPaths.length).toBeLessThan(13);
  });

  it("exposes optional fs.stat when runtime.statFile is provided and omits it otherwise", async () => {
    const baseRuntime = (): RuntimeSession => ({
      defaultWorkingDirectory: "/workspace",
      id: "stat-wire",
      async existsFile() { return true; },
      async listFiles() { return []; },
      async makeDirectory() {},
      async readBinaryFile() { return null; },
      async removeFile() {},
      async run() { return { exitCode: 0, stderr: "", stdout: "" }; },
      async stop() {},
      async writeBinaryFile() {},
    });
    const withoutStat = createSandboxSession(baseRuntime(), {
      executionAuthority: { filesystem: { mode: "isolated" }, network: "none", runtime: "custom" },
    } as never);
    expect(withoutStat.fs.stat).toBeUndefined();

    let receivedSignal: AbortSignal | undefined;
    const withStat = createSandboxSession({
      ...baseRuntime(),
      async statFile({ abortSignal, path }) {
        receivedSignal = abortSignal;
        return path === "/workspace/a.txt" ? { path, size: 7, type: "file" } : null;
      },
    }, {
      executionAuthority: { filesystem: { mode: "isolated" }, network: "none", runtime: "custom" },
    } as never);
    const controller = new AbortController();
    await expect(withStat.fs.stat!("/workspace/a.txt", { signal: controller.signal })).resolves.toEqual({
      path: "/workspace/a.txt",
      size: 7,
      type: "file",
    });
    expect(receivedSignal).toBe(controller.signal);
    await expect(withStat.fs.stat!("/workspace/missing.txt")).resolves.toBeNull();
  });

  it("lists trusted-host files, directories, and symlinks deterministically with exclusions", async () => {
    const workspace = await tempRoot("vitehub-trusted-walk-");
    await mkdir(join(workspace, "a/nested"), { recursive: true });
    await mkdir(join(workspace, "excluded/deep"), { recursive: true });
    await writeFile(join(workspace, "a/nested/file.txt"), "hello");
    await writeFile(join(workspace, "excluded/deep/secret.txt"), "secret");
    await symlink(join(workspace, "a/nested/file.txt"), join(workspace, "a/link.txt"));
    await symlink(join(workspace, "missing"), join(workspace, "dangling.txt"));

    const session = await openTrustedHost({ cwd: workspace });
    const listed = await session.fs.list(session.cwd, {
      exclude: [`${session.cwd}/excluded`],
      recursive: true,
    });
    expect(listed).toEqual([
      { path: `${session.cwd}/a`, size: undefined, type: "directory" },
      { path: `${session.cwd}/a/link.txt`, size: undefined, type: "symlink" },
      { path: `${session.cwd}/a/nested`, size: undefined, type: "directory" },
      { path: `${session.cwd}/a/nested/file.txt`, size: 5, type: "file" },
      { path: `${session.cwd}/dangling.txt`, size: undefined, type: "symlink" },
    ]);
  });
});
