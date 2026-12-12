import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveSandbox } from "../src/internal/resolve.ts";
import { createTrustedHostRuntime } from "../src/internal/trusted-host.ts";
import { sandboxProvider, type TestSession } from "./helpers.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("createTrustedHostRuntime", () => {
  it("keeps the default workspace separate from runtime-owned paths", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = (await sandboxProvider(sandbox).createSession()) as
      TestSession & { root: string };

    try {
      expect(session.defaultWorkingDirectory).toBe(join(session.root, "workspace"));
      await expect(stat(session.defaultWorkingDirectory)).resolves.toMatchObject({});
      expect(session.defaultWorkingDirectory).not.toBe(session.root);
      await expect(session.run({ command: "pwd" })).resolves.toMatchObject({
        stdout: `${session.defaultWorkingDirectory}\n`,
      });
    } finally {
      await session.destroy?.();
    }
  });

  it("keeps a path whose first name starts with .. inside the session", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandbox.open();

    try {
      await session.fs.writeFile("..notes/today.txt", new TextEncoder().encode("inside"));

      await expect(session.fs.readFile("..notes/today.txt")).resolves.toEqual(new TextEncoder().encode("inside"));
      await expect(session.fs.exists("../notes")).rejects.toThrow("escapes the session root");
    } finally {
      await session.close();
    }
  });

  it("reports dangling symlinks as existing files", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandbox.open();

    try {
      await symlink("missing.txt", join(session.cwd, "dangling.txt"));

      await expect(session.fs.exists("workspace/dangling.txt")).resolves.toBe(true);
      await expect(session.fs.list("workspace")).resolves.toContainEqual({
        path: "workspace/dangling.txt",
        type: "symlink",
      });
    } finally {
      await session.close();
    }
  });

  it("materializes a relative workspace from the process directory", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await writeFile(join(workspace, "marker.txt"), "workspace");

    const sandbox = await resolveSandbox(
      { cwd: relative(process.cwd(), workspace), runtime: createTrustedHostRuntime() },
      {},
    );
    const session = await sandboxProvider(sandbox).createSession();

    await expect(session.readTextFile({ path: "workspace/marker.txt" })).resolves.toBe("workspace");
    await session.destroy?.();
  });

  it("anchors deferred Home files to the resolved workspace", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await writeFile(join(workspace, "credential"), "anchored");
    const originalCwd = process.cwd();
    const sandbox = await (async () => {
      try {
        process.chdir(root);
        return await resolveSandbox(
          {
            cwd: "workspace",
            home: { files: { ".acme/credential": { from: "credential" } } },
            runtime: createTrustedHostRuntime(),
          },
          {},
        );
      } finally {
        process.chdir(originalCwd);
      }
    })();

    const session = (await sandboxProvider(sandbox).createSession()) as typeof sessionWithEnv;
    await expect(readFile(join(session.env.HOME, ".acme", "credential"), "utf8")).resolves.toBe(
      "anchored",
    );
    await session.destroy?.();
  });

  it("materializes one private environment for every Sandbox command", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "state");
    const ambientHome = join(root, "ambient");
    const bin = join(root, "bin");
    await Promise.all([
      mkdir(join(workspace, ".vitehub", "sandbox"), { recursive: true }),
      mkdir(join(ambientHome, ".codex"), { recursive: true }),
      mkdir(bin),
    ]);
    await Promise.all([
      writeFile(join(workspace, ".vitehub", "sandbox", "gitconfig"), "[credential]\n\thelper = test\n"),
      writeFile(join(ambientHome, ".codex", "auth.json"), "ambient"),
      executable(bin, "gh", 'test "$GH_TOKEN" = declared && test -f "$HOME/.gitconfig"'),
    ]);

    const sandbox = await withEnvironment(
      {
        AMBIENT_TOKEN: "must-not-leak",
        HOME: ambientHome,
        PATH: bin,
      },
      () =>
        resolveSandbox(
          {
            cwd: workspace,
            env: {
              GH_TOKEN: "declared",
            },
            home: {
              files: {
                ".gitconfig": { from: ".vitehub/sandbox/gitconfig" },
                ".codex/config.toml": { contents: 'cli_auth_credentials_store = "file"\n' },
              },
              state: {
                ".codex": {
                  key: "portable-sandbox-test/codex",
                  seed: {
                    "auth.json": { contents: "seed" },
                  },
                },
              },
            },
            requires: [{ command: "gh", args: ["auth", "status"] }],
            runtime: createTrustedHostRuntime({ stateRoot }),
          },
          {},
        ),
    );

    expect(sandbox.plan).toMatchObject({
      cache: { state: "disposable" },
      environment: {},
      executionAuthority: {
        credentials: "unknown",
        environment: "selected",
        filesystem: { access: "read-write", scope: "host" },
        isolation: "none",
        network: "unrestricted",
        processes: "arbitrary",
      },
      home: {
        state: [{ identity: expect.any(String), path: ".codex" }],
      },
      requirements: [{ command: "gh", name: "gh auth status" }],
      runtime: "trusted-host",
      workspace: { path: workspace, state: "authoritative" },
    });
    expect(sandbox.open).toBeTypeOf("function");
    expect(JSON.stringify(sandbox)).not.toContain("declared");
    expect(JSON.stringify(sandbox.plan.executionAuthority)).not.toContain("sandbox");
    const otherStateSandbox = await resolveSandbox(
      {
        home: { state: { ".codex": { key: "portable-sandbox-test/codex" } } },
        runtime: createTrustedHostRuntime({ stateRoot: join(root, "other-state") }),
      },
      {},
    );
    expect(otherStateSandbox.plan.home.state[0]?.identity)
      .not.toBe(sandbox.plan.home.state[0]?.identity);
    const unidentifiedRuntime = createTrustedHostRuntime({ stateRoot });
    const prepare = unidentifiedRuntime.prepare.bind(unidentifiedRuntime);
    unidentifiedRuntime.prepare = async input => ({
      ...await prepare(input),
      home: undefined,
    });
    await expect(resolveSandbox({
      home: { state: { ".codex": { key: "portable-sandbox-test/codex" } } },
      runtime: unidentifiedRuntime,
    }, {})).rejects.toThrow("must declare an opaque Home state identity");
    for (const identity of [1, {}]) {
      unidentifiedRuntime.prepare = async input => ({
        ...await prepare(input),
        home: { state: [{ identity, path: ".codex" }] },
      }) as never;
      await expect(resolveSandbox({
        home: { state: { ".codex": { key: "portable-sandbox-test/codex" } } },
        runtime: unidentifiedRuntime,
      }, {})).rejects.toThrow("must declare an opaque Home state identity");
    }

    const session = (await withEnvironment(
      { PATH: bin },
      async () => await sandboxProvider(sandbox).createSession(),
    )) as typeof sessionWithEnv;
    const home = session.env.HOME;
    expect(home).not.toBe(ambientHome);
    expect(session.env).toMatchObject({
      GH_TOKEN: "declared",
      HOME: home,
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_STATE_HOME: join(home, ".local", "state"),
    });
    expect(session.env.AMBIENT_TOKEN).toBeUndefined();
    await expect(readFile(join(home, ".gitconfig"), "utf8")).resolves.toContain("helper = test");
    await expect(readFile(join(home, ".codex", "auth.json"), "utf8")).resolves.toBe("seed");
    await expect(readFile(join(home, ".codex", "config.toml"), "utf8")).resolves.toContain("file");
    expect((await stat(home)).mode & 0o777).toBe(0o700);
    expect((await stat(join(home, ".gitconfig"))).mode & 0o777).toBe(0o600);
    expect((await stat(join(home, ".codex", "auth.json"))).mode & 0o777).toBe(0o600);
    await expect(session.run({ command: "true", env: { HOME: ambientHome } })).rejects.toThrow(
      "cannot override HOME",
    );
    await expect(session.run({ command: "true", env: { CODEX_HOME: ambientHome } })).rejects.toThrow(
      "cannot override CODEX_HOME",
    );
    await expect(session.run({ command: "true", env: { "A.B": "unsupported" } })).rejects.toThrow(
      "Invalid Sandbox environment variable: A.B",
    );
    await session.destroy?.();
  });

  it("persists writable state and never reapplies a stale seed", async () => {
    const root = await temporaryRoot();
    const stateRoot = join(root, "state");
    let seeds = 0;
    const sandbox = await resolveSandbox(
      {
        home: {
          state: {
            ".codex": {
              key: "portable-sandbox-test/persistence",
              seed: {
                "auth.json": { contents: () => `${++seeds}` },
              },
            },
          },
        },
        runtime: createTrustedHostRuntime({ stateRoot }),
      },
      {},
    );
    const sessionHost = sandboxProvider(sandbox);

    const first = await sessionHost.createSession();
    await first.run({
      command:
        'printf refreshed > "$HOME/.codex/auth.next" && mv "$HOME/.codex/auth.next" "$HOME/.codex/auth.json"',
    });
    await first.destroy?.();

    const second = (await sessionHost.createSession()) as typeof sessionWithEnv;
    await expect(readFile(join(second.env.HOME, ".codex", "auth.json"), "utf8")).resolves.toBe(
      "refreshed",
    );
    expect(seeds).toBe(1);
    await second.destroy?.();
  });

  it("removes static projections that leave writable state", async () => {
    const root = await temporaryRoot();
    const stateRoot = join(root, "state");
    const definition = (project: boolean) => ({
      home: {
        ...(project ? { files: { ".codex/config.toml": { contents: "projected" } } } : {}),
        state: { ".codex": { key: "portable-sandbox-test/projections" } },
      },
      runtime: createTrustedHostRuntime({ stateRoot }),
    });

    const firstSandbox = await resolveSandbox(definition(true), {});
    const first = (await sandboxProvider(firstSandbox).createSession()) as typeof sessionWithEnv;
    await expect(readFile(join(first.env.HOME, ".codex", "config.toml"), "utf8")).resolves.toBe("projected");
    await first.destroy?.();

    const secondSandbox = await resolveSandbox(definition(false), {});
    const second = (await sandboxProvider(secondSandbox).createSession()) as typeof sessionWithEnv;
    await expect(stat(join(second.env.HOME, ".codex", "config.toml"))).rejects.toMatchObject({ code: "ENOENT" });
    await second.destroy?.();
  });

  it("replaces writable state directories with projected files", async () => {
    const root = await temporaryRoot();
    const stateRoot = join(root, "state");
    const withoutProjection = await resolveSandbox({
      home: { state: { ".codex": { key: "portable-sandbox-test/directory-projection" } } },
      runtime: createTrustedHostRuntime({ stateRoot }),
    }, {});
    const first = (await sandboxProvider(withoutProjection).createSession()) as typeof sessionWithEnv;
    await mkdir(join(first.env.HOME, ".codex", "config.toml"));
    await first.destroy?.();

    const withProjection = await resolveSandbox({
      home: {
        files: { ".codex/config.toml": { contents: "projected" } },
        state: { ".codex": { key: "portable-sandbox-test/directory-projection" } },
      },
      runtime: createTrustedHostRuntime({ stateRoot }),
    }, {});
    const second = (await sandboxProvider(withProjection).createSession()) as typeof sessionWithEnv;
    await expect(readFile(join(second.env.HOME, ".codex", "config.toml"), "utf8")).resolves.toBe("projected");
    await second.destroy?.();
  });

  it("rejects projected files beneath symlinked writable state parents", async () => {
    const root = await temporaryRoot();
    const stateRoot = join(root, "state");
    const outside = join(root, "outside");
    const key = "portable-sandbox-test/projected-symlink";
    const persistent = join(stateRoot, createHash("sha256").update(key).digest("hex"));
    await Promise.all([mkdir(persistent, { recursive: true }), mkdir(outside)]);
    await symlink(outside, join(persistent, "skills"));
    const sandbox = await resolveSandbox(
      {
        home: {
          files: { ".codex/skills/review/SKILL.md": { contents: "projected" } },
          state: { ".codex": { key } },
        },
        runtime: createTrustedHostRuntime({ stateRoot }),
      },
      {},
    );

    await expect(sandboxProvider(sandbox).createSession()).rejects.toThrow(
      "projected path escapes writable state",
    );
    await expect(stat(join(outside, "review", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("serializes sessions sharing writable state", async () => {
    const root = await temporaryRoot();
    const sandbox = await resolveSandbox(
      {
        home: { state: { ".codex": { key: "portable-sandbox-test/lease" } } },
        runtime: createTrustedHostRuntime({ stateRoot: join(root, "state") }),
      },
      {},
    );
    const sessionHost = sandboxProvider(sandbox);
    const first = await sessionHost.createSession();
    let opened = false;
    const second = sessionHost.createSession().then((session) => {
      opened = true;
      return session;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opened).toBe(false);
    await first.destroy?.();
    await (await second).destroy?.();
  });

  it("stops background state writers before releasing the lease", async () => {
    if (process.platform === "win32") return;
    const root = await temporaryRoot();
    const sandbox = await resolveSandbox(
      {
        home: {
          state: {
            ".acme": {
              key: "portable-sandbox-test/background-writer",
              seed: { "auth.json": { contents: "stable" } },
            },
          },
        },
        runtime: createTrustedHostRuntime({ stateRoot: join(root, "state") }),
      },
      {},
    );
    const sessionHost = sandboxProvider(sandbox);
    const first = await sessionHost.createSession();
    await first.run({
      command: '(sleep 0.2; printf late > "$HOME/.acme/auth.json") >/dev/null 2>&1 &',
    });
    await first.destroy?.();
    await new Promise((resolve) => setTimeout(resolve, 300));

    const second = (await sessionHost.createSession()) as typeof sessionWithEnv;
    await expect(readFile(join(second.env.HOME, ".acme", "auth.json"), "utf8")).resolves.toBe(
      "stable",
    );
    await second.destroy?.();
  });

  it("drops completed command process groups before teardown", async () => {
    if (process.platform === "win32") return;
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();
    await session.run({ command: "true" });

    const kill = vi.spyOn(process, "kill");
    try {
      await session.destroy?.();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it.skipIf(process.platform !== "linux")("stops commands that left their process group when the session closes", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();
    const result = await session.run({ command: "setsid sh -c 'echo $$; exec sleep 600 >/dev/null 2>&1' &" });
    const leftover = Number(result.stdout.trim());
    try {
      expect(leftover).toBeGreaterThan(0);
      await session.destroy?.();
      await expect.poll(() => readFile(`/proc/${leftover}/stat`, "utf8").then(stat => !/\) Z /.test(stat), () => false)).toBe(false);
    } finally {
      try {
        process.kill(leftover, "SIGKILL");
      } catch {}
    }
  });

  it("closes stdin for exec() unless the caller passes input", async () => {
    if (process.platform === "win32") return;
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandbox.open();

    try {
      await expect(session.exec("cat", [], { timeout: 3_000 })).resolves.toMatchObject({ code: 0, stdout: "" });
      await expect(session.exec("wc", ["-l"], { timeout: 3_000 })).resolves.toMatchObject({ code: 0, stdout: expect.stringMatching(/^\s*0\n$/) });

      await expect(session.exec("cat", [], { stdin: "hello" })).resolves.toMatchObject({ code: 0, stdout: "hello" });
      await expect(session.exec("wc", ["-l"], { stdin: new TextEncoder().encode("a\nb\n") })).resolves.toMatchObject({ stdout: expect.stringMatching(/^\s*2\n$/) });
      await expect(session.exec("true", [], { stdin: "x".repeat(4 * 1024 * 1024) })).resolves.toMatchObject({ code: 0 });
    } finally {
      await session.close();
    }
  });

  it("closes completed command sessions idempotently", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();

    await session.run({ command: "true" });
    await session.destroy?.();
    await session.destroy?.();
  });

  it("retries trusted-host teardown after a failed stop", async () => {
    if (process.platform === "win32") return;
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();
    const handle = await session.spawn({ command: "sleep 30" });
    const originalKill = process.kill.bind(process);
    let failStop = true;
    const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === -handle.pid! && signal === "SIGTERM" && failStop) {
        failStop = false;
        throw new Error("stop failed");
      }
      return originalKill(pid, signal);
    });
    try {
      await expect(session.destroy()).rejects.toThrow("stop failed");
      await expect(stat(session.root)).resolves.toMatchObject({});
      await session.destroy();
      await expect(stat(session.root)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      kill.mockRestore();
      await session.destroy().catch(() => undefined);
      await handle.kill().catch(() => undefined);
    }
  });

  it("reports a teardown that keeps failing after initialization failed", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const remove = vi.mocked(rm);
    const originalRemove = remove.getMockImplementation()!;
    let sessionRoot: string | undefined;
    let failedRemovals = 0;
    remove.mockImplementation(async (path, options) => {
      if (sessionRoot !== undefined && path === sessionRoot) {
        failedRemovals++;
        throw new Error("root removal failed");
      }
      return originalRemove(path, options);
    });
    try {
      const failure = await sandboxProvider(sandbox).createSession({
        async onFirstCreate(session) {
          sessionRoot = (session as TestSession & { root: string }).root;
          throw new Error("initialization failed");
        },
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).errors).toEqual([
        expect.objectContaining({ message: "initialization failed" }),
        expect.objectContaining({ message: "root removal failed" }),
      ]);
      expect(failedRemovals).toBe(3);
    } finally {
      remove.mockImplementation(originalRemove);
      if (sessionRoot) roots.push(sessionRoot);
    }
  });

  it("retries state-lock removal after a failed release", async () => {
    const root = await temporaryRoot();
    const stateRoot = join(root, "state");
    const key = "portable-sandbox-test/retry-lock-release";
    const lock = `${join(stateRoot, createHash("sha256").update(key).digest("hex"))}.lock`;
    const sandbox = await resolveSandbox({
      home: { state: { ".acme": { key } } },
      runtime: createTrustedHostRuntime({ stateRoot }),
    }, {});
    const session = await sandboxProvider(sandbox).createSession();
    const remove = vi.mocked(rm);
    const originalRemove = remove.getMockImplementation()!;
    let failRelease = true;
    remove.mockImplementation(async (path, options) => {
      if (path === lock && failRelease) {
        failRelease = false;
        throw new Error("lock removal failed");
      }
      return originalRemove(path, options);
    });
    try {
      await expect(session.destroy()).rejects.toThrow("lock removal failed");
      await expect(stat(lock)).resolves.toMatchObject({});
      await session.destroy();
      await expect(stat(lock)).rejects.toMatchObject({ code: "ENOENT" });
      const next = await sandboxProvider(sandbox).createSession();
      await next.destroy();
    } finally {
      remove.mockImplementation(originalRemove);
      await session.destroy().catch(() => undefined);
    }
  });

  it("recovers a Home state lease after reporting failed initialization cleanup", async () => {
    const root = await temporaryRoot();
    const stateRoot = join(root, "state");
    const key = "portable-sandbox-test/recover-initialization-lease";
    const lock = `${join(stateRoot, createHash("sha256").update(key).digest("hex"))}.lock`;
    const sandbox = await resolveSandbox({
      home: { state: { ".acme": { key } } },
      runtime: createTrustedHostRuntime({ stateRoot }),
    }, {});
    const remove = vi.mocked(rm);
    const originalRemove = remove.getMockImplementation()!;
    const initError = new Error("initialization failed");
    const leaseError = Object.assign(new Error("lock removal busy"), { code: "EBUSY" });
    let busy = true;
    remove.mockImplementation(async (path, options) => {
      if (path === lock && busy) throw leaseError;
      return originalRemove(path, options);
    });
    try {
      const failure = await sandbox.open({
        async initialize() { throw initError; },
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).errors).toEqual([initError, leaseError]);
      await expect(stat(lock)).resolves.toBeDefined();
      busy = false;
      const next = await sandbox.open({ signal: AbortSignal.timeout(2_000) });
      await next.close();
    } finally {
      remove.mockImplementation(originalRemove);
    }
  });

  it("does not start commands with an already-aborted signal", async () => {
    const root = await temporaryRoot();
    const marker = join(root, "started");
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));

    await expect(
      session.run({ abortSignal: controller.signal, command: `touch '${marker}'` }),
    ).rejects.toThrow("cancelled");
    await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    await session.destroy?.();
  });

  it.each(["SIGKILL", "KILL", undefined])("terminates a SIGTERM-ignoring process with %s", async (signal) => {
    if (process.platform === "win32") return;
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandbox.open();
    try {
      const child = await session.spawn!(process.execPath, ["-e",
        "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)",
      ]);
      const reader = child.stdout.getReader();
      await reader.read();
      reader.releaseLock();
      await expect(Promise.race([
        child.kill(signal).then(() => "killed"),
        new Promise(resolve => setTimeout(resolve, 1_500, "still running")),
      ])).resolves.toBe("killed");
      await expect(child.wait()).resolves.toMatchObject({ code: 1 });
    } finally {
      await session.close();
    }
  });

  it("terminates surviving descendants after the leader exits without shortening the grace period", async () => {
    if (process.platform === "win32") return;
    const root = await temporaryRoot();
    const survived = join(root, "survived");
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandbox.open();
    let descendantPid: number | undefined;
    try {
      const descendantCode = [
        "process.on('SIGTERM', () => {",
        "  setTimeout(() => require('node:fs').writeFileSync(process.argv[1], ''), 400);",
        "});",
        "process.send(process.pid);",
        "setInterval(() => {}, 1000);",
      ].join("\n");
      const child = await session.spawn!("exec", [process.execPath, "-e", [
        "const { spawn } = require('node:child_process');",
        `const descendant = spawn(process.execPath, ['-e', ${JSON.stringify(descendantCode)}, ${JSON.stringify(survived)}], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });`,
        "descendant.once('message', pid => {",
        "  descendant.disconnect(); descendant.unref(); console.log(pid);",
        "});",
        "process.on('SIGTERM', () => process.exit(0));",
        "setInterval(() => {}, 1000);",
      ].join("\n")]);
      const reader = child.stdout.getReader();
      const ready = await reader.read();
      reader.releaseLock();
      descendantPid = Number(new TextDecoder().decode(ready.value));
      expect(descendantPid).toBeGreaterThan(0);
      const started = performance.now();
      await child.kill();
      expect(performance.now() - started).toBeGreaterThanOrEqual(200);
      await expect(child.wait()).resolves.toMatchObject({ code: 0 });
      await new Promise(resolve => setTimeout(resolve, 450));
      await expect(stat(survived)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (descendantPid) {
        try {
          process.kill(descendantPid, "SIGKILL");
        } catch (error) {
          expect(error).toMatchObject({ code: "ESRCH" });
        }
      }
      await session.close();
    }
  });

  it("normalizes portable signal names before forwarding them to Node", async () => {
    if (process.platform === "win32") return;
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandbox.open();
    try {
      const child = await session.spawn!(process.execPath, ["-e",
        "console.log('ready'); setInterval(() => {}, 1000)",
      ]);
      const reader = child.stdout.getReader();
      await reader.read();
      reader.releaseLock();
      await child.kill("TERM");
      await expect(child.wait()).resolves.toMatchObject({ code: 1 });
    } finally {
      await session.close();
    }
  });

  it("does not start commands cancelled during working-directory resolution", async () => {
    const root = await temporaryRoot();
    const marker = join(root, "started");
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();
    const controller = new AbortController();
    const reason = new Error("cancelled");

    try {
      const running = session.run({
        abortSignal: controller.signal,
        command: `touch '${marker}'`,
      });
      controller.abort(reason);

      await expect(running).rejects.toBe(reason);
      await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await session.destroy?.();
    }
  });

  it("preserves cancellation when abort listener registration starts late", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();
    const controller = new AbortController();
    const reason = new Error("cancelled");
    const addEventListener = controller.signal.addEventListener.bind(controller.signal);
    const registration = vi
      .spyOn(controller.signal, "addEventListener")
      .mockImplementation((type, listener, options) => {
        controller.abort(reason);
        addEventListener(type, listener, options);
      });

    try {
      const child = await session.spawn({
        abortSignal: controller.signal,
        command: `node -e "setInterval(() => {}, 1000)"`,
      });
      const settled = child.wait().then(
        () => undefined,
        (error: unknown) => error,
      );

      await expect(
        Promise.race([
          settled,
          new Promise((resolvePromise) => setTimeout(resolvePromise, 1_500, "still-running")),
        ]),
      ).resolves.toBe(reason);
      if (process.platform !== "win32")
        await vi.waitFor(() => expect(() => process.kill(-child.pid!, 0)).toThrow());
    } finally {
      registration.mockRestore();
      await session.destroy?.();
    }
  });

  it("observes an aborted background process before wait is called", async () => {
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();
    const controller = new AbortController();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const child = await session.spawn({
        abortSignal: controller.signal,
        command: "node -e \"setInterval(() => {}, 1000)\"",
      });
      controller.abort(new Error("cancelled"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
      await expect(child.wait()).rejects.toThrow("cancelled");
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await session.destroy?.();
    }
  });

  it("force-kills commands that ignore abort termination", async () => {
    if (process.platform === "win32") return;
    const root = await temporaryRoot();
    const marker = join(root, "ready");
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandboxProvider(sandbox).createSession();
    const controller = new AbortController();
    const reason = new Error("cancelled");
    const child = await session.spawn({
      abortSignal: controller.signal,
      command: `node -e "require('node:fs').writeFileSync(process.env.READY_MARKER, ''); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"`,
      env: { READY_MARKER: marker },
    });

    try {
      await vi.waitFor(() => expect(stat(marker)).resolves.toMatchObject({}));
      const settled = child.wait().then(
        () => undefined,
        (error: unknown) => error,
      );
      controller.abort(reason);

      await expect(Promise.race([
        settled,
        new Promise((resolvePromise) => setTimeout(resolvePromise, 1_500, "still-running")),
      ])).resolves.toBe(reason);
      await vi.waitFor(() => expect(() => process.kill(-child.pid!, 0)).toThrow());
    } finally {
      await session.destroy?.();
    }
  });

  it("retries seed materialization after a later boot failure", async () => {
    const root = await temporaryRoot();
    let attempts = 0;
    const sandbox = await resolveSandbox(
      {
        home: {
          state: {
            ".acme": {
              key: "portable-sandbox-test/seed-retry",
              seed: {
                "auth.json": { contents: () => (++attempts === 1 ? "bad" : "seed") },
              },
            },
          },
        },
        runtime: createTrustedHostRuntime({ stateRoot: join(root, "state") }),
      },
      {},
    );
    const sessionHost = sandboxProvider(sandbox);

    await expect(
      sessionHost.createSession({
        onFirstCreate: async () => {
          throw new Error("bad seed");
        },
      }),
    ).rejects.toThrow("bad seed");
    const session = (await sessionHost.createSession()) as typeof sessionWithEnv;
    await expect(readFile(join(session.env.HOME, ".acme", "auth.json"), "utf8")).resolves.toBe(
      "seed",
    );
    expect(attempts).toBe(2);
    await session.destroy?.();
  });

  it("invalidates resumable identity for resolved inputs without exposing secrets", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const outside = join(root, "outside");
    await Promise.all([mkdir(workspace), mkdir(outside)]);
    await writeFile(join(outside, "credential"), "outside");
    await symlink(join(outside, "credential"), join(workspace, "credential"));

    const definition = (token: string, key = "portable-sandbox-test/identity") =>
      ({
        cwd: workspace,
        env: { ACME_TOKEN: token },
        home: {
          files: { ".acme/credential": { from: "credential" } },
          state: { ".state": { key } },
        },
        runtime: createTrustedHostRuntime({ stateRoot: join(root, "state") }),
      }) as const;
    const first = await resolveSandbox(definition("secret-one"), {});
    const rotated = await resolveSandbox(definition("secret-two"), {});
    const differentState = await resolveSandbox(
      definition("secret-two", "portable-sandbox-test/other"),
      {},
    );

    expect(rotated.plan.identity).not.toBe(first.plan.identity);
    expect(differentState.plan.identity).not.toBe(first.plan.identity);
    expect(JSON.stringify(first)).not.toContain("secret-one");
    await expect(sandboxProvider(first).createSession()).rejects.toThrow(
      "Sandbox project file is unavailable: credential",
    );
  });

  it("fails closed when a declared input is missing", async () => {
    const root = await temporaryRoot();
    const ambientHome = join(root, "ambient");
    await mkdir(ambientHome);
    const sandbox = await withEnvironment({ GH_TOKEN: "ambient", HOME: ambientHome }, () =>
      resolveSandbox(
        {
          env: { GH_TOKEN: () => undefined },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    );

    await expect(sandboxProvider(sandbox).createSession()).rejects.toThrow(
      "Sandbox environment value GH_TOKEN is required",
    );
  });

  it("validates generic requirements after materialization", async () => {
    const root = await temporaryRoot();
    const bin = join(root, "bin");
    await mkdir(bin);
    await executable(bin, "acme", 'test "$HOME" != "$AMBIENT_HOME" && test "$ACME_TOKEN" = ready');

    const sandbox = await withEnvironment({ PATH: bin }, () =>
      resolveSandbox(
        {
          env: { ACME_TOKEN: "ready", AMBIENT_HOME: process.env.HOME || "" },
          requires: ["acme"],
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    );

    const session = await withEnvironment(
      { PATH: bin },
      async () => await sandboxProvider(sandbox).createSession(),
    );
    await session.destroy?.();
  });

  it("validates requirements with the Windows Path environment key", async () => {
    const root = await temporaryRoot();
    const bin = join(root, "bin");
    await mkdir(bin);
    await executable(bin, "acme", "exit 0");

    const sandbox = await withEnvironment({ PATH: "", Path: bin }, () =>
      resolveSandbox({ requires: ["acme"], runtime: createTrustedHostRuntime() }, {}),
    );
    const session = await withEnvironment(
      { PATH: "", Path: bin },
      async () => await sandboxProvider(sandbox).createSession(),
    );
    await session.destroy?.();
  });

  it("does not validate requirements from the ambient process directory", async () => {
    const sandbox = await resolveSandbox(
      {
        requires: [{ command: "sh", args: ["-c", "test -f package.json"] }],
        runtime: createTrustedHostRuntime(),
      },
      {},
    );

    await expect(sandboxProvider(sandbox).createSession()).rejects.toThrow(
      'Sandbox requirement "sh -c test -f package.json" failed',
    );
  });

  it("reports trusted-host requirement errors without exposing Sandbox environment values", async () => {
    const sandbox = await resolveSandbox(
      {
        env: { ACCESS_TOKEN: "trusted-host-secret" },
        requires: [{
          command: "sh",
          args: [
            "-c",
            'printf "credential %s was rejected\\n" "$ACCESS_TOKEN" >&2; exit 3',
            "trusted-host-secret",
          ],
        }],
        runtime: createTrustedHostRuntime(),
      },
      {},
    );

    const failure = await sandboxProvider(sandbox).createSession()
      .catch((error: unknown) => error as Error) as Error;
    expect(failure.message).toContain('Sandbox requirement "sh -c');
    expect(failure.message).toContain('[redacted]" failed');
    expect(failure.message).toContain("exit code 3: credential [redacted] was rejected");
    expect(failure.message).not.toContain("trusted-host-secret");
  });

  it("reports trusted-host requirement errors without exposing Home file contents", async () => {
    const sandbox = await resolveSandbox(
      {
        home: { files: { ".acme/token": { contents: "file-backed-secret\n" } } },
        requires: [{
          command: "sh",
          args: ["-c", 'cat "$HOME/.acme/token" >&2; exit 3'],
        }],
        runtime: createTrustedHostRuntime(),
      },
      {},
    );

    const failure = await sandboxProvider(sandbox).createSession()
      .catch((error: unknown) => error as Error) as Error;
    expect(failure.message).toContain("exit code 3: [redacted]");
    expect(failure.message).not.toContain("file-backed-secret");
  });

  it("bounds trusted-host requirement checks with their configured timeout", async () => {
    const sandbox = await resolveSandbox(
      {
        requires: [{
          command: process.execPath,
          args: [
            "-e",
            "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)",
          ],
          timeout: 20,
        }],
        runtime: createTrustedHostRuntime(),
      },
      {},
    );

    await expect(sandboxProvider(sandbox).createSession()).rejects.toThrow("timed out after 20ms");
  });

  it("suppresses requirement output when durable Home state is mounted", async () => {
    const root = await temporaryRoot();
    const sandbox = await resolveSandbox(
      {
        home: {
          state: {
            ".acme": {
              key: "requirement-diagnostic-state",
              seed: { token: { contents: "durable-state-secret" } },
            },
          },
        },
        requires: [{
          command: "sh",
          args: ["-c", 'cat "$HOME/.acme/token" >&2; exit 3'],
        }],
        runtime: createTrustedHostRuntime({ stateRoot: join(root, "state") }),
      },
      {},
    );

    const failure = await sandboxProvider(sandbox).createSession()
      .catch((error: unknown) => error as Error) as Error;
    expect(failure.message).toContain("exit code 3");
    expect(failure.message).not.toContain("durable-state-secret");
  });

  it("resolves relative requirement executables from the Sandbox workspace", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    await mkdir(join(workspace, "bin"), { recursive: true });
    await executable(join(workspace, "bin"), "check", "exit 0");
    const sandbox = await resolveSandbox(
      {
        cwd: workspace,
        requires: [{ command: "./bin/check", args: [] }],
        runtime: createTrustedHostRuntime(),
      },
      {},
    );

    const session = await sandboxProvider(sandbox).createSession();
    await session.destroy?.();
  });

  it("rejects invalid targets and reserved environment variables", async () => {
    await expect(
      resolveSandbox(
        {
          home: { files: { "../auth.json": { contents: "secret" } } },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    ).rejects.toThrow("relative POSIX path");
    await expect(
      resolveSandbox(
        {
          env: { HOME: "/ambient" },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    ).rejects.toThrow("HOME is managed by the Sandbox runtime");
    await expect(
      resolveSandbox(
        {
          env: { CODEX_HOME: "/ambient" },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    ).rejects.toThrow("CODEX_HOME is managed by the Sandbox runtime");
    await expect(
      resolveSandbox(
        {
          home: {
            files: { ".config": { contents: "file" }, ".config/acme": { contents: "nested" } },
          },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    ).rejects.toThrow("home.files targets conflict");
    await expect(
      resolveSandbox(
        {
          home: {
            state: {
              ".first": { key: "shared" },
              ".second": { key: "shared" },
            },
          },
          runtime: createTrustedHostRuntime({ stateRoot: "/tmp/vitehub-duplicate-state-test" }),
        },
        {},
      ),
    ).rejects.toThrow("Sandbox state keys must be unique");
    await expect(
      resolveSandbox(
        {
          home: {
            files: { ".acme/foo/bar": { contents: "static" } },
            state: {
              ".acme": {
                key: "seed-file-ancestor",
                seed: { foo: { contents: "seed" } },
              },
            },
          },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    ).rejects.toThrow("home.state .acme projected targets conflict");
    await expect(
      resolveSandbox(
        {
          home: {
            files: { ".acme/auth.json": { contents: "static" } },
            state: {
              ".acme": {
                key: "same-file",
                seed: { "auth.json": { contents: "seed" } },
              },
            },
          },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    ).rejects.toThrow("home.state .acme projected targets conflict");
    await expect(
      resolveSandbox(
        {
          home: {
            files: { ".acme/foo": { contents: "static" } },
            state: {
              ".acme": {
                key: "static-file-ancestor",
                seed: { "foo/bar": { contents: "seed" } },
              },
            },
          },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    ).rejects.toThrow("home.state .acme projected targets conflict");
  });

  it("preserves a caller-owned state root and resolves symlinked ancestors", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "state");
    await Promise.all([mkdir(workspace), mkdir(stateRoot, { mode: 0o755 })]);
    await chmod(stateRoot, 0o755);

    const sandbox = await resolveSandbox(
      {
        home: { state: { ".acme": { key: "portable-sandbox-test/root-mode" } } },
        runtime: createTrustedHostRuntime({ stateRoot }),
      },
      {},
    );
    const session = await sandboxProvider(sandbox).createSession();
    expect((await stat(stateRoot)).mode & 0o777).toBe(0o755);
    await session.destroy?.();

    const linkedRoot = join(root, "linked");
    await symlink(workspace, linkedRoot);
    await expect(
      resolveSandbox(
        {
          cwd: workspace,
          home: { state: { ".acme": { key: "portable-sandbox-test/symlink-root" } } },
          runtime: createTrustedHostRuntime({ stateRoot: join(linkedRoot, "state") }),
        },
        {},
      ),
    ).rejects.toThrow("outside the authoritative workspace");
  });

  it("pins a canonical state root from prepare through open", async () => {
    const root = await temporaryRoot();
    const first = join(root, "first");
    const second = join(root, "second");
    const linked = join(root, "linked");
    await Promise.all([mkdir(first), mkdir(second)]);
    await symlink(first, linked);
    const sandbox = await resolveSandbox({
      home: { state: { ".acme": { key: "portable-sandbox-test/pinned-root", seed: { marker: { contents: "first" } } } } },
      runtime: createTrustedHostRuntime({ stateRoot: join(linked, "state") }),
    }, {});

    await rm(linked);
    await symlink(second, linked);
    const session = await sandbox.open();
    await expect(session.exec("sh", ["-c", 'cat "$HOME/.acme/marker"'])).resolves.toMatchObject({ stdout: "first" });
    await session.close();
    await expect(stat(join(first, "state"))).resolves.toBeDefined();
    await expect(stat(join(second, "state"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("requires a durable root for writable state", async () => {
    await expect(
      resolveSandbox(
        {
          home: { state: { ".codex": { key: "codex" } } },
          runtime: createTrustedHostRuntime(),
        },
        {},
      ),
    ).rejects.toThrow("stateRoot");
    await expect(
      resolveSandbox(
        {
          home: { state: { ".codex": { key: "codex" } } },
          runtime: createTrustedHostRuntime({ stateRoot: "relative" }),
        },
        {},
      ),
    ).rejects.toThrow("absolute path");
  });
});

async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-test-"));
  roots.push(root);
  return root;
}

async function executable(bin: string, name: string, body: string) {
  const path = join(bin, name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
}

const sessionWithEnv = {} as TestSession & {
  env: Record<string, string>;
};

async function withEnvironment<T>(environment: Record<string, string>, run: () => Promise<T>) {
  const original = Object.fromEntries(
    Object.keys(environment).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, environment);
  try {
    return await run();
  } finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}
