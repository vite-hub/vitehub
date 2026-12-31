import { execFile, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { access, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { afterEach, describe, expect, it, vi } from "vitest"

import { resolveSandbox } from "../src/internal/resolve.ts"
import { createCrabboxRuntime, pruneWorkspaceForArchive, rejectSymlinkedArchiveParents } from "../src/internal/crabbox.ts"
import { sandboxProvider } from "./helpers.ts"
import { fixtureNodeVersion, fixturePnpmVersion, hostPlatformSuffix, startToolchainFixture, writeProject } from "./toolchain-fixtures.ts"

const roots: string[] = []
const execFileAsync = promisify(execFile)

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

describe("createCrabboxRuntime", () => {
  it("resolves a provider-neutral Sandbox without serializing its runtime bridge", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    await mkdir(workspace)

    const sandbox = await resolveSandbox({
      runtime: createCrabboxRuntime({ profile: "babysitter" }),
      requires: [{ command: "gh", args: ["auth", "status"], timeout: 5_000 }, "pnpm"],
      cwd: ({ worktree }: { worktree: string }) => worktree,
    }, { worktree: workspace }, { requires: [
          { command: "codex", args: ["login", "status"] },
          { command: "gh", args: ["auth", "status"], timeout: 5_000 },
        ],
      },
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
      runtime: "crabbox",
      requirements: [
        { command: "gh", name: "gh auth status", timeout: 5_000 },
        { command: "pnpm", name: "pnpm" },
        { command: "codex", name: "codex login status" },
      ],
      workspace: { path: await realpath(workspace), state: "authoritative" },
    })
    expect(sandbox.open).toBeTypeOf("function")
    expect(JSON.stringify(sandbox.plan.executionAuthority)).not.toContain("sandbox")
  })

  it("materializes a disposable exact Git checkout without workspace synchronization", async () => {
    const root = await temporaryRoot()
    const repository = join(root, "repository")
    const bin = join(root, "bin")
    const log = join(root, "crabbox.log")
    await Promise.all([mkdir(repository), mkdir(bin)])
    await fakeCrabbox(bin)
    await runGit(repository, ["init", "--initial-branch=main"])
    await writeFile(join(repository, "README.md"), "checkout\n")
    await runGit(repository, ["add", "README.md"])
    await runGit(repository, [
      "-c", "user.name=Fixture",
      "-c", "user.email=fixture@example.com",
      "commit", "-m", "initial",
    ])
    const sha = (await execFileAsync("git", ["-C", repository, "rev-parse", "HEAD"])).stdout.trim()

    await withEnvironment(
      { CRABBOX_TEST_LOG: log, PATH: `${bin}:${process.env.PATH || ""}` },
      async () => {
        const sandbox = await resolveSandbox({
          checkout: { ref: "refs/heads/main", remote: repository, sha },
          runtime: createCrabboxRuntime({ profile: "babysitter" }),
        }, {})
        expect(sandbox.plan.workspace).toEqual({ state: "disposable", workDir: "workspace" })
        const session = await sandboxProvider(sandbox).createSession()
        const sessionRoot = dirname(session.defaultWorkingDirectory)
        expect(session.workspaceTarget).toBe(join(sessionRoot, "workspace"))
        await expect(session.run({
          command: "git rev-parse HEAD",
          workingDirectory: join(sessionRoot, "workspace"),
        })).resolves.toMatchObject({ exitCode: 0, stdout: `${sha}\n` })
        await expect(session.run({
          command: [
            "git config user.name Fixture",
            "git config user.email fixture@example.com",
            "printf 'pushed from Crabbox\\n' > CHANGELOG.md",
            "git add CHANGELOG.md",
            "git commit -m update",
            "git push origin HEAD:refs/heads/crabbox-test",
          ].join(" && "),
          workingDirectory: join(sessionRoot, "workspace"),
        })).resolves.toMatchObject({ exitCode: 0 })
        await session.destroy?.()
        await expect(stat(sessionRoot)).rejects.toMatchObject({ code: "ENOENT" })

        const pushed = (await execFileAsync(
          "git",
          ["-C", repository, "rev-parse", "refs/heads/crabbox-test"],
        )).stdout.trim()
        expect(pushed).not.toBe(sha)

        const invocations = await readFile(log, "utf8")
        expect(invocations).toContain("--no-sync")
        expect(invocations.split("\n").filter(invocation => invocation.includes("|cp|"))).toHaveLength(1)
      },
    )
  }, 30_000)

  it("removes a disposable checkout with read-only nested content when closed", async () => {
    const root = await temporaryRoot()
    const repository = join(root, "repository")
    const bin = join(root, "bin")
    await Promise.all([mkdir(repository), mkdir(bin)])
    await fakeCrabbox(bin)
    await runGit(repository, ["init", "--initial-branch=main"])
    await writeFile(join(repository, "README.md"), "checkout\n")
    await runGit(repository, ["add", "README.md"])
    await runGit(repository, [
      "-c", "user.name=Fixture",
      "-c", "user.email=fixture@example.com",
      "commit", "-m", "initial",
    ])
    const sha = (await execFileAsync("git", ["-C", repository, "rev-parse", "HEAD"])).stdout.trim()

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({
        checkout: { ref: "refs/heads/main", remote: repository, sha },
        runtime: createCrabboxRuntime({ profile: "babysitter" }),
      }, {})
      const session = await sandbox.open()
      expect(session.inspectionConcurrency).toBe(1)
      expect(session.materializationConcurrency).toBe(1)
      const sessionRoot = dirname(session.cwd)
      await expect(session.exec("sh", ["-c", "mkdir read-only && touch read-only/file && chmod 400 read-only/file && chmod 500 read-only"], {
        cwd: session.cwd,
      })).resolves.toMatchObject({ code: 0 })

      await session.close()

      await expect(stat(sessionRoot)).rejects.toMatchObject({ code: "ENOENT" })
    })
  }, 30_000)

  it("forwards spawned process stdin through the Crabbox command", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({ runtime: createCrabboxRuntime({ profile: "babysitter" }), cwd: workspace }, {})
      const session = await sandbox.open()
      try {
        await expect(session.exec("cat", [], { stdin: "input" })).rejects.toMatchObject({ code: "SANDBOX_OPERATION_UNSUPPORTED" })
        const child = await session.spawn!("sh", ["-c", "while read -r line; do printf 'got:%s\\n' \"$line\"; done"])
        const writer = child.stdin!.getWriter()
        await writer.write(new TextEncoder().encode("one\ntwo\n"))
        await writer.close()

        await expect(new Response(child.stdout).text()).resolves.toBe("got:one\ngot:two\n")
        await expect(child.wait()).resolves.toEqual({ code: 0 })
      }
      finally {
        await session.close()
      }
    })
  }, 30_000)

  it("rejects kill signals that Crabbox cannot forward", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({ runtime: createCrabboxRuntime({ profile: "babysitter" }), cwd: workspace }, {})
      const session = await sandbox.open()
      try {
        const child = await session.spawn!("true")
        await expect(child.kill("SIGINT")).rejects.toMatchObject({ code: "SANDBOX_R0165" })
        await expect(child.wait()).resolves.toEqual({ code: 0 })
      }
      finally {
        await session.close()
      }
    })
  }, 30_000)

  it.skipIf(process.platform !== "linux")("reclaims session-marked processes across supervisors and preserves unrelated root observers", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({
        runtime: createCrabboxRuntime({ profile: "babysitter" }),
        cwd: workspace,
        env: { VITEHUB_SANDBOX_SESSION: "caller-overwrite" },
      }, {})
      const session = await sandboxProvider(sandbox).createSession()
      const marker = await session.run({ command: 'printf "%s" "$VITEHUB_SANDBOX_SESSION"' })
      expect(marker).toMatchObject({ exitCode: 0, stdout: session.root })
      await expect(session.run({ command: "true", env: { VITEHUB_SANDBOX_SESSION: "caller-overwrite" } }))
        .rejects.toThrow("cannot override VITEHUB_SANDBOX_SESSION")
      const originalParents = new Map<number, number>()
      const spawnedPid = (output: string) => {
        const [parent, pid] = output.trim().split(/\s+/).map(Number)
        expect(parent).toBeGreaterThan(0)
        expect(pid).toBeGreaterThan(0)
        originalParents.set(pid!, parent!)
        return pid!
      }
      const spawnOrphan = async (argument: string, cwd?: string, sandboxRoot?: string) => {
        const result = await session.run({
          command: `node -e 'const { spawn } = require("node:child_process"); const cwd = process.argv[2] || undefined; const env = { PATH: process.env.PATH, PWD: cwd || "/", VITEHUB_SANDBOX_SESSION: process.env.VITEHUB_SANDBOX_SESSION, ...(process.argv[3] ? { SANDBOX_ROOT: process.argv[3] } : {}) }; const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)", process.argv[1]], { cwd, detached: true, env, stdio: "ignore" }); child.unref(); console.log(process.pid, child.pid)' '${argument}' '${cwd || ""}' '${sandboxRoot || ""}'`,
        })
        expect(result.exitCode).toBe(0)
        return spawnedPid(result.stdout)
      }
      const ownedPid = await spawnOrphan(`${session.root}/owned`)
      const cwdOwnedPid = await spawnOrphan("unmarked", session.root)
      await session.run({ command: `mkdir -p -- '${session.root}.other'` })
      const envOwnedPid = await spawnOrphan("unmarked", `${session.root}.other`, session.root)
      const fdTree = await session.run({
          command: `node -e 'const { openSync } = require("node:fs"); const { spawn } = require("node:child_process"); const fd = openSync(process.argv[1], "a"); const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { cwd: process.argv[2], detached: true, env: { PATH: process.env.PATH, PWD: process.argv[2], VITEHUB_SANDBOX_SESSION: process.env.VITEHUB_SANDBOX_SESSION }, stdio: ["ignore", "ignore", "ignore", fd] }); child.unref(); console.log(process.pid, child.pid)' '${session.root}/fd-owned' '${session.root}.other'`,
      })
      const fdOwnedPid = spawnedPid(fdTree.stdout)
      const commandOwnedPid = await spawnOrphan(`sleep 5; echo x >> ${session.root}/late-write`, `${session.root}.other`)
      const treePidFile = `${session.root}/tree-child.pid`
      const tree = await session.run({
        command: `node -e 'const { spawn } = require("node:child_process"); const child = spawn(process.execPath, ["-e", "const { spawn } = require(\\"node:child_process\\"); const child = spawn(process.execPath, [\\"-e\\", \\"setInterval(() => {}, 60000)\\"], { stdio: \\"ignore\\" }); require(\\"node:fs\\").writeFileSync(process.argv[1], String(child.pid)); setInterval(() => {}, 60000)", process.argv[1]], { cwd: process.argv[2], detached: true, stdio: "ignore" }); child.unref(); console.log(process.pid, child.pid)' '${treePidFile}' '${session.root}'`,
      })
      const treeParentPid = spawnedPid(tree.stdout)
      const treeChildPid = Number(await vi.waitFor(async () => await readFile(treePidFile, "utf8")))
      const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)", `${session.root}.other/keep`], {
        cwd: `${session.root}.other`,
        env: { PATH: process.env.PATH, VITEHUB_SANDBOX_SESSION: `${session.root}.other` },
        stdio: "ignore",
      })
      const unrelatedPid = unrelated.pid!
      const observerPidFile = join(root, "observer.pid")
      const observer = spawn(process.execPath, ["-e", `
        const { openSync, writeFileSync } = require("node:fs")
        openSync(process.argv[1] + "/observed", "w")
        writeFileSync(process.argv[2], String(process.pid))
        setInterval(() => {}, 60000)
      `, session.root, observerPidFile], {
        cwd: session.root,
        env: { PATH: process.env.PATH, SANDBOX_ROOT: session.root },
        stdio: "ignore",
      })
      const supervisorConfig = join(root, "supervisor.json")
      const supervisedPidFile = join(root, "supervised.pid")
      await writeFile(supervisorConfig, JSON.stringify({ sandboxRoot: session.root, marker: marker.stdout, pidFile: supervisedPidFile }))
      const supervisor = spawn(process.execPath, ["-e", `
        const { readFileSync, writeFileSync } = require("node:fs")
        const { spawn } = require("node:child_process")
        const config = JSON.parse(readFileSync(process.argv[1], "utf8"))
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)", config.sandboxRoot], {
          env: { PATH: process.env.PATH, VITEHUB_SANDBOX_SESSION: config.marker },
          stdio: "ignore",
        })
        writeFileSync(config.pidFile, String(child.pid))
        setInterval(() => {}, 60000)
      `, supervisorConfig], {
        cwd: `${session.root}.other`,
        env: { PATH: process.env.PATH },
        stdio: "ignore",
      })
      let supervisedPid: number | undefined

      try {
        await vi.waitFor(async () => expect(await readFile(observerPidFile, "utf8")).toBe(String(observer.pid)))
        supervisedPid = Number(await vi.waitFor(async () => await readFile(supervisedPidFile, "utf8")))
        await expect(readFile(`/proc/${supervisedPid}/status`, "utf8")).resolves.toContain(`PPid:\t${supervisor.pid}`)
        await vi.waitFor(async () => {
          for (const [pid, originalParent] of originalParents) {
            const status = await readFile(`/proc/${pid}/status`, "utf8")
            const parent = Number(/^PPid:\s+(\d+)/m.exec(status)?.[1])
            expect(parent).toBeGreaterThan(0)
            expect(parent).not.toBe(originalParent)
          }
        })
        await session.destroy()
        await expect(stat(session.root)).rejects.toMatchObject({ code: "ENOENT" })
        await vi.waitFor(async () => {
          const status = await readFile(`/proc/${ownedPid}/status`, "utf8").catch(() => undefined)
          expect(status === undefined || /^State:\s+Z/m.test(status)).toBe(true)
          const cwdStatus = await readFile(`/proc/${cwdOwnedPid}/status`, "utf8").catch(() => undefined)
          expect(cwdStatus === undefined || /^State:\s+Z/m.test(cwdStatus)).toBe(true)
          const treeChildStatus = await readFile(`/proc/${treeChildPid}/status`, "utf8").catch(() => undefined)
          expect(treeChildStatus === undefined || /^State:\s+Z/m.test(treeChildStatus)).toBe(true)
          const envStatus = await readFile(`/proc/${envOwnedPid}/status`, "utf8").catch(() => undefined)
          expect(envStatus === undefined || /^State:\s+Z/m.test(envStatus)).toBe(true)
          const fdStatus = await readFile(`/proc/${fdOwnedPid}/status`, "utf8").catch(() => undefined)
          expect(fdStatus === undefined || /^State:\s+Z/m.test(fdStatus)).toBe(true)
          const commandStatus = await readFile(`/proc/${commandOwnedPid}/status`, "utf8").catch(() => undefined)
          expect(commandStatus === undefined || /^State:\s+Z/m.test(commandStatus)).toBe(true)
          const supervisedStatus = await readFile(`/proc/${supervisedPid}/status`, "utf8").catch(() => undefined)
          expect(supervisedStatus === undefined || /^State:\s+Z/m.test(supervisedStatus)).toBe(true)
        })
        expect(() => process.kill(unrelatedPid, 0)).not.toThrow()
        expect(() => process.kill(supervisor.pid!, 0)).not.toThrow()
        expect(() => process.kill(observer.pid!, 0)).not.toThrow()
        expect(observer.signalCode).toBe(null)
      }
      finally {
        observer.kill("SIGKILL")
        supervisor.kill("SIGKILL")
        if (supervisedPid) try { process.kill(supervisedPid, "SIGKILL") } catch {}
        try { process.kill(unrelatedPid, "SIGKILL") } catch {}
        try { process.kill(ownedPid, "SIGKILL") } catch {}
        try { process.kill(cwdOwnedPid, "SIGKILL") } catch {}
        try { process.kill(treeParentPid, "SIGKILL") } catch {}
        try { process.kill(treeChildPid, "SIGKILL") } catch {}
        try { process.kill(envOwnedPid, "SIGKILL") } catch {}
        try { process.kill(fdOwnedPid, "SIGKILL") } catch {}
        try { process.kill(commandOwnedPid, "SIGKILL") } catch {}
        await rm(`${session.root}.other`, { force: true, recursive: true })
      }
    })
  }, 30_000)

  it("removes a partial disposable checkout when revision verification fails", async () => {
    const root = await temporaryRoot()
    const repository = join(root, "repository")
    const bin = join(root, "bin")
    const log = join(root, "crabbox.log")
    await Promise.all([mkdir(repository), mkdir(bin)])
    await fakeCrabbox(bin)
    await runGit(repository, ["init", "--initial-branch=main"])
    await writeFile(join(repository, "README.md"), "checkout\n")
    await runGit(repository, ["add", "README.md"])
    await runGit(repository, [
      "-c", "user.name=Fixture",
      "-c", "user.email=fixture@example.com",
      "commit", "-m", "initial",
    ])

    await withEnvironment(
      { CRABBOX_TEST_LOG: log, PATH: `${bin}:${process.env.PATH || ""}` },
      async () => {
        const sandbox = await resolveSandbox({
          checkout: {
            ref: "refs/heads/main",
            remote: repository,
            sha: "0".repeat(40),
          },
          runtime: createCrabboxRuntime({ profile: "babysitter" }),
        }, {})

        await expect(
          sandboxProvider(sandbox).createSession(),
        ).rejects.toThrow("checkout revision mismatch")
        const cleanup = (await readFile(log, "utf8"))
          .trim()
          .split("\n")
          .findLast(invocation => (
            invocation.includes("rm -rf --") && invocation.includes("/tmp/vitehub-sandbox.")
          ))
        expect(cleanup).toBeDefined()
        const sessionRoot = cleanup?.match(/\/tmp\/vitehub-sandbox\.[A-Za-z0-9]+/)?.[0]
        expect(sessionRoot).toBeDefined()
        await expect(stat(sessionRoot!)).rejects.toMatchObject({ code: "ENOENT" })
      },
    )
  }, 30_000)

  it("rejects invalid Sandbox requirement names", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    await mkdir(workspace)

    await expect(resolveSandbox({
      runtime: createCrabboxRuntime(),
      requires: [""],
      cwd: workspace,
    }, {})).rejects.toThrow("Sandbox requirements must be non-empty commands");
    await expect(resolveSandbox({
      runtime: createCrabboxRuntime(),
      requires: [null as never],
      cwd: workspace,
    }, {})).rejects.toThrow("Sandbox requirements must be commands or direct command checks");
    for (const timeout of [0, -1, 1.5, Number.NaN, 2 ** 31]) {
      await expect(resolveSandbox({
        runtime: createCrabboxRuntime(),
        requires: [{ command: "gh", timeout }],
        cwd: workspace,
      }, {})).rejects.toThrow("Sandbox requirement timeout must be a positive integer");
    }
  })

  it("materializes environment, files, and writable state before validation", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "remote-state");
    const bin = join(root, "bin");
    const log = join(root, "crabbox.log");
    await Promise.all([mkdir(workspace), mkdir(bin), mkdir(stateRoot, { mode: 0o755 })]);
    await chmod(stateRoot, 0o755);
    await fakeCrabbox(bin);
    await executable(
      bin,
      "acme",
      'test "$ACME_TOKEN" = ready && test -f "$HOME/.acme/config.toml" && test -f "$HOME/.acme/auth.json"',
    );

    await withEnvironment(
      { CRABBOX_TEST_LOG: log, PATH: `${bin}:${process.env.PATH || ""}` },
      async () => {
        const sandbox = await resolveSandbox(
          {
            cwd: workspace,
            env: { ACME_TOKEN: "ready" },
            home: {
              files: { ".acme/config.toml": { contents: 'mode = "file"\n' } },
              state: {
                ".acme": {
                  key: "portable-sandbox-test/acme",
                  seed: { "auth.json": { contents: "seed" } },
                },
              },
            },
            requires: [{ command: "acme", args: ["auth", "status"] }],
            runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
          },
          {},
        );
        const sessionHost = sandboxProvider(sandbox);
        const first = await sessionHost.createSession();
        await expect(
          first.run({ command: 'printf "%s|" "$ACME_TOKEN"; cat "$HOME/.acme/auth.json"' }),
        ).resolves.toMatchObject({ stdout: "ready|seed" });
        await expect(first.run({ command: "true", env: { HOME: "/ambient" } })).rejects.toThrow(
          "cannot override HOME",
        );
        await expect(
          first.run({ command: "true", env: { CODEX_HOME: "/ambient" } }),
        ).rejects.toThrow("cannot override CODEX_HOME");
        await first.run({
          command:
            'printf refreshed > "$HOME/.acme/auth.next" && mv "$HOME/.acme/auth.next" "$HOME/.acme/auth.json"',
        });
        await first.run({ command: 'rm "$HOME/.acme/config.toml" && mkdir "$HOME/.acme/config.toml"' });
        await first.destroy?.();

        const second = await sessionHost.createSession();
        await expect(
          second.run({ command: 'cat "$HOME/.acme/auth.json" "$HOME/.acme/config.toml"' }),
        ).resolves.toMatchObject({ stdout: 'refreshedmode = "file"\n' });
        await second.destroy?.();

        const withoutProjection = await resolveSandbox(
          {
            cwd: workspace,
            home: { state: { ".acme": { key: "portable-sandbox-test/acme" } } },
            runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
          },
          {},
        );
        const third = await sandboxProvider(withoutProjection).createSession();
        await expect(
          third.run({ command: 'test ! -e "$HOME/.acme/config.toml" && cat "$HOME/.acme/auth.json"' }),
        ).resolves.toMatchObject({ stdout: "refreshed" });
        await third.destroy?.();
        expect((await stat(stateRoot)).mode & 0o777).toBe(0o755);

        const invocations = await readFile(log, "utf8");
        expect(invocations).not.toContain("ready");
        expect(invocations).not.toContain("c2VlZA==");
      },
    );
  }, 30_000);

  it("retries remote state seeding after a later boot failure", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "remote-state");
    const bin = join(root, "bin");
    let attempts = 0;
    await Promise.all([mkdir(workspace), mkdir(bin)]);
    await fakeCrabbox(bin);

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({
          cwd: workspace,
          home: {
            state: {
              ".acme": {
                key: "portable-sandbox-test/remote-seed-retry",
                seed: {
                  "auth.json": { contents: () => (++attempts === 1 ? "bad" : "seed") },
                },
              },
            },
          },
          runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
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
      const session = await sessionHost.createSession();
      await expect(session.run({ command: 'cat "$HOME/.acme/auth.json"' })).resolves.toMatchObject({
        stdout: "seed",
      });
      expect(attempts).toBe(2);
      await session.destroy?.();
    });
  }, 30_000);

  it("serializes writable state across different workspaces", async () => {
    const root = await temporaryRoot();
    const workspaces = [join(root, "pr-1"), join(root, "pr-2")];
    const stateRoot = join(root, "remote-state");
    const bin = join(root, "bin");
    await Promise.all([...workspaces.map((workspace) => mkdir(workspace)), mkdir(bin)]);
    await fakeCrabbox(bin);

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sessionHosts = await Promise.all(
        workspaces.map(async (cwd) => {
          const sandbox = await resolveSandbox(
            {
              cwd,
              home: { state: { ".acme": { key: "portable-sandbox-test/shared-remote-state" } } },
              runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
            },
            {},
          );
          return sandboxProvider(sandbox);
        }),
      );
      const first = await sessionHosts[0].createSession();
      let opened = false;
      const second = sessionHosts[1].createSession().then((session) => {
        opened = true;
        return session;
      });

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(opened).toBe(false);
      await first.destroy?.();
      await (await second).destroy?.();
    });
  }, 30_000);

  it("preserves non-directory remote state targets", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "remote-state");
    const bin = join(root, "bin");
    await Promise.all([mkdir(workspace), mkdir(bin)]);
    await fakeCrabbox(bin);

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox(
        {
          cwd: workspace,
          home: { state: { ".acme": { key: "portable-sandbox-test/non-directory" } } },
          runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
        },
        {},
      );
      const sessionHost = sandboxProvider(sandbox);
      const first = await sessionHost.createSession();
      await first.destroy?.();
      const entries = await readdir(stateRoot, { withFileTypes: true });
      const state = entries.find((entry) => entry.isDirectory() && entry.name !== ".locks");
      expect(state).toBeDefined();
      const persistent = join(stateRoot, state!.name);
      await rm(persistent, { recursive: true });
      await writeFile(persistent, "operator-owned");

      await expect(sessionHost.createSession()).rejects.toThrow("inspect Sandbox state");
      await expect(readFile(persistent, "utf8")).resolves.toBe("operator-owned");
    });
  }, 30_000);

  it("invalidates a session when its remote state lease is lost", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "remote-state");
    const holder = join(root, "state-holder.pid");
    const bin = join(root, "bin");
    await Promise.all([mkdir(workspace), mkdir(bin)]);
    await fakeCrabbox(bin);

    await withEnvironment(
      {
        CRABBOX_TEST_STATE_HOLDER: holder,
        PATH: `${bin}:${process.env.PATH || ""}`,
      },
      async () => {
        const sandbox = await resolveSandbox(
          {
            cwd: workspace,
            home: { state: { ".acme": { key: "portable-sandbox-test/lost-remote-state" } } },
            runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
          },
          {},
        );
        const sessionHost = sandboxProvider(sandbox);
        const session = await sessionHost.createSession();
        const holderPid = Number(await readFile(holder, "utf8"));
        process.kill(holderPid, "SIGKILL");

        let failure: unknown;
        for (let attempt = 0; attempt < 100 && !failure; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          try {
            await session.run({ command: "true" });
          } catch (error) {
            failure = error;
          }
        }
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toContain("Crabbox state lease was lost");
        await expect(session.destroy?.()).rejects.toThrow("Crabbox state lease was lost");
        const remaining = await readdir(stateRoot);
        expect(remaining.filter((name) => name.endsWith(".lock") || name.startsWith(".vitehub-owner-"))).toEqual([]);
        const next = await sessionHost.createSession({ abortSignal: AbortSignal.timeout(5_000) });
        await expect(next.run({ command: "true" })).resolves.toMatchObject({ exitCode: 0 });
        await next.destroy?.();
      },
    );
  }, 30_000);

  it("keeps a live lock when its owner changes between reading the pid and the token", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "remote-state");
    const bin = join(root, "bin");
    await Promise.all([mkdir(workspace), mkdir(bin), mkdir(stateRoot, { mode: 0o755 })]);
    await fakeCrabbox(bin);

    const key = "portable-sandbox-test/lock-handover";
    const lock = join(stateRoot, `${createHash("sha256").update(key).digest("hex")}.lock`);
    const deadOwner = join(root, "owner-dead");
    const liveOwner = join(root, "owner-live");
    const deadPid = (await execFileAsync("sh", ["-c", "true & echo $!; wait"])).stdout.trim();
    await writeFile(deadOwner, `${deadPid}\ntoken-dead\n`);
    await writeFile(liveOwner, `${process.pid}\ntoken-live\n`);
    await execFileAsync("ln", [deadOwner, lock]);

    const realSed = (await execFileAsync("sh", ["-c", "command -v sed"])).stdout.trim();
    const handover = join(root, "handover");
    const released = join(root, "released");
    await executable(
      bin,
      "sed",
      `"${realSed}" "$@"; status=$?
for last; do :; done
if [ "$last" = "${lock}" ] && [ ! -e "${handover}" ]; then
  : > "${handover}"
  rm -f "${lock}" && ln "${liveOwner}" "${lock}"
  (sleep 3; : > "${released}"; rm -f "${lock}") >/dev/null 2>&1 &
fi
exit $status`,
    );

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox(
        {
          cwd: workspace,
          home: { state: { ".acme": { key } } },
          runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
        },
        {},
      );
      const session = await sandboxProvider(sandbox).createSession();
      await expect(access(released)).resolves.toBeUndefined();
      await session.destroy?.();
    });
  }, 30_000);

  it("finishes stale lock recovery before exiting on TERM", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "remote-state");
    const bin = join(root, "bin");
    await Promise.all([mkdir(workspace), mkdir(bin), mkdir(stateRoot, { mode: 0o755 })]);
    await fakeCrabbox(bin);

    const key = "portable-sandbox-test/term-during-recovery";
    const lock = join(stateRoot, `${createHash("sha256").update(key).digest("hex")}.lock`);
    const deadPid = (await execFileAsync("sh", ["-c", "true & echo $!; wait"])).stdout.trim();
    await writeFile(lock, `${deadPid}\ntoken-dead\n`);
    const holder = join(root, "state-holder.pid");
    const realLn = (await execFileAsync("sh", ["-c", "command -v ln"])).stdout.trim();
    await executable(
      bin,
      "ln",
      `"${realLn}" "$@" || exit 1
if [ "$3" = "${lock}.stale-token-dead" ]; then kill -TERM "$(cat "${holder}")" "$$"; fi`,
    );

    await withEnvironment({ CRABBOX_TEST_STATE_HOLDER: holder, PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox(
        {
          cwd: workspace,
          home: { state: { ".acme": { key } } },
          runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
        },
        {},
      );
      const provider = sandboxProvider(sandbox);
      await expect(provider.createSession()).rejects.toBeInstanceOf(Error);
      await access(`${lock}.stale-token-dead`);
      await expect(access(lock)).rejects.toMatchObject({ code: "ENOENT" });
      const session = await provider.createSession();
      await session.destroy?.();
    });
  }, 30_000);

  it("exits a lock wait when the shell receives TERM", async () => {
    const root = await temporaryRoot();
    const workspace = join(root, "workspace");
    const stateRoot = join(root, "remote-state");
    const holder = join(root, "state-holder.pid");
    const bin = join(root, "bin");
    await Promise.all([mkdir(workspace), mkdir(bin), mkdir(stateRoot, { mode: 0o755 })]);
    await fakeCrabbox(bin);

    const key = "portable-sandbox-test/term-during-lock-wait";
    const owner = join(root, "owner");
    await writeFile(owner, `${process.pid}\ntoken-live\n`);
    await execFileAsync("ln", [owner, join(stateRoot, `${createHash("sha256").update(key).digest("hex")}.lock`)]);

    await withEnvironment({ CRABBOX_TEST_STATE_HOLDER: holder, PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox(
        {
          cwd: workspace,
          home: { state: { ".acme": { key } } },
          runtime: createCrabboxRuntime({ profile: "babysitter", stateRoot }),
        },
        {},
      );
      const creating = sandboxProvider(sandbox).createSession().catch((error: unknown) => error);
      let holderPid = 0;
      for (let attempt = 0; attempt < 500 && !holderPid; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        holderPid = Number(await readFile(holder, "utf8").catch(() => 0));
      }
      expect(holderPid).toBeGreaterThan(0);
      const ownerWritten = async () => (await readdir(stateRoot)).some((name) => name.startsWith(".vitehub-owner-"));
      for (let attempt = 0; attempt < 500 && !(await ownerWritten()); attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
      await new Promise((resolve) => setTimeout(resolve, 100));

      const alive = () => {
        try {
          process.kill(holderPid, 0);
          return true;
        } catch {
          return false;
        }
      };
      process.kill(holderPid, "SIGTERM");
      for (let attempt = 0; attempt < 200 && alive(); attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
      const stillAlive = alive();
      if (stillAlive) process.kill(holderPid, "SIGKILL");
      expect(stillAlive).toBe(false);
      await expect(creating).resolves.toBeInstanceOf(Error);
    });
  }, 30_000);

  it("canonicalizes symlinked workspace roots", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const linkedWorkspace = join(root, "linked-workspace")
    await mkdir(workspace)
    await symlink(workspace, linkedWorkspace)

    const sandbox = await resolveSandbox({ runtime: createCrabboxRuntime(), cwd: linkedWorkspace }, {})

    expect(sandbox.plan.workspace.path).toBe(await realpath(workspace))
  })

  it("rejects archive entries beneath local symlinks", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const source = join(root, "source")
    const archive = join(root, "workspace.tar")
    await Promise.all([mkdir(workspace), mkdir(join(source, "linked"), { recursive: true })])
    await writeFile(join(source, "linked", "file.txt"), "remote")
    await execFileAsync("tar", ["-cf", archive, "-C", source, "linked/file.txt"])
    await symlink(root, join(workspace, "linked"))

    await expect(rejectSymlinkedArchiveParents(workspace, archive)).rejects.toThrow("conflicts with local symlink: linked")
  })

  it("reports the first conflicting symlink deterministically when checking many parent directories in parallel", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const source = join(root, "source")
    const archive = join(root, "workspace.tar")
    await Promise.all([mkdir(workspace), mkdir(source)])
    const entries: string[] = []
    for (let index = 0; index < 48; index++) {
      const name = `dir-${String(index).padStart(2, "0")}`
      await mkdir(join(source, name), { recursive: true })
      await writeFile(join(source, name, "file.txt"), "remote")
      entries.push(`${name}/file.txt`)
    }
    await execFileAsync("tar", ["-cf", archive, "-C", source, ...entries])
    await symlink(root, join(workspace, "dir-10"))
    await symlink(root, join(workspace, "dir-40"))

    await expect(rejectSymlinkedArchiveParents(workspace, archive)).rejects.toThrow("conflicts with local symlink: dir-10")
  })

  it("rejects unsafe workspace archive paths", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    const archive = join(root, "workspace.tar")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await writeFile(archive, "")
    await executable(bin, "tar", `test "$1" = -tf || exit 2\nprintf '%s\\n' '../outside.txt'`)

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      await expect(rejectSymlinkedArchiveParents(workspace, archive)).rejects.toThrow("archive contains an invalid path")
    })
  })

  it("removes empty parents before extracting replacement entries", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const source = join(root, "source")
    const archive = join(root, "workspace.tar")
    await Promise.all([mkdir(join(workspace, "dir", "sub"), { recursive: true }), mkdir(source)])
    await writeFile(join(workspace, "dir", "sub", "file.txt"), "local")
    await writeFile(join(source, "dir"), "remote")
    await execFileAsync("tar", ["-cf", archive, "-C", source, "dir"])

    await pruneWorkspaceForArchive(workspace, archive, ["dir/sub/file.txt"])

    await expect(stat(join(workspace, "dir"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("removes deleted empty directories", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const source = join(root, "source")
    const archive = join(root, "workspace.tar")
    await Promise.all([mkdir(join(workspace, "empty"), { recursive: true }), mkdir(source)])
    await execFileAsync("tar", ["-cf", archive, "-C", source, "."])

    await pruneWorkspaceForArchive(workspace, archive, ["empty"])

    await expect(stat(join(workspace, "empty"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("replaces files with archived directories", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const source = join(root, "source")
    const archive = join(root, "workspace.tar")
    await Promise.all([mkdir(workspace), mkdir(join(source, "entry"), { recursive: true })])
    await Promise.all([writeFile(join(workspace, "entry"), "file"), writeFile(join(source, "entry", "nested.txt"), "nested")])
    await execFileAsync("tar", ["-cf", archive, "-C", source, "."])

    await pruneWorkspaceForArchive(workspace, archive, ["entry"])
    await execFileAsync("tar", ["-xf", archive, "-C", workspace])

    await expect(readFile(join(workspace, "entry", "nested.txt"), "utf8")).resolves.toBe("nested")
  })

  it("removes directories replaced by archived symlinks", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const source = join(root, "source")
    const archive = join(root, "workspace.tar")
    await Promise.all([mkdir(join(workspace, "entry"), { recursive: true }), mkdir(source)])
    await writeFile(join(workspace, "entry", "file.txt"), "local")
    await symlink("target", join(source, "entry"))
    await execFileAsync("tar", ["-cf", archive, "-C", source, "entry"])

    await pruneWorkspaceForArchive(workspace, archive, ["entry", "entry/file.txt"])

    await expect(stat(join(workspace, "entry"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects deleted paths beneath local symlinks", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const source = join(root, "source")
    const archive = join(root, "workspace.tar")
    await Promise.all([mkdir(workspace), mkdir(source)])
    await symlink(root, join(workspace, "linked"))
    await writeFile(join(root, "outside.txt"), "keep")
    await execFileAsync("tar", ["-cf", archive, "-C", source, "."])

    await expect(pruneWorkspaceForArchive(workspace, archive, ["linked/outside.txt"])).rejects.toThrow("conflicts with local symlink: linked")
    await expect(readFile(join(root, "outside.txt"), "utf8")).resolves.toBe("keep")
  })

  it("boots through Crabbox, validates requirements there, and preserves workspace mutations", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    const log = join(root, "crabbox.log")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await Promise.all([
      writeFile(join(workspace, ".env"), "local"),
      writeFile(join(workspace, ".gitignore"), ".env\n"),
      writeFile(join(workspace, "deleted.txt"), "delete me"),
      writeFile(join(workspace, "newly-ignored.txt"), "keep me"),
    ])
    await runGit(workspace, ["init"])
    await runGit(workspace, ["add", ".gitignore", "deleted.txt"])
    await fakeCrabbox(bin)
    await Promise.all([
      executable(bin, "codex", "exit 0"),
      executable(bin, "gh", "exit 0"),
      executable(bin, "pnpm", "exit 0"),
    ])

    await withEnvironment({ CRABBOX_TEST_LOG: log, PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({
        runtime: createCrabboxRuntime({ network: "direct", profile: "babysitter", reclaim: true }),
        requires: ["codex", { command: "gh", args: ["auth", "status"] }, "pnpm"],
        cwd: workspace,
      }, {},
        );
        const sessionHost = sandboxProvider(sandbox)
      const session = await sessionHost.createSession()
      const cacheRoot = dirname(session.defaultWorkingDirectory)
      expect(session.workspaceTarget).toBeUndefined()

      await session.writeTextFile({ content: "cache", path: "cache.txt" })
      await session.writeTextFile({ content: "CACHE", path: "cache.txt" })
      await expect(session.readTextFile({ path: "cache.txt" })).resolves.toBe("CACHE")
      await session.writeTextFile({ content: "cache", path: "cache.txt" })
      await expect(session.readTextFile({ path: "cache.txt" })).resolves.toBe("cache")
      await session.run({ command: `ln -s cache.txt ${cacheRoot}/linked-cache.txt` })
      await expect(session.readTextFile({ path: "linked-cache.txt" })).resolves.toBe("cache")
      await session.writeTextFile({ content: "updated", path: "linked-cache.txt" })
      await expect(session.run({ command: `test -L ${cacheRoot}/linked-cache.txt && cat ${cacheRoot}/cache.txt` })).resolves.toMatchObject({ exitCode: 0, stdout: "updated" })
      await session.run({ command: `ln -s missing-cache.txt ${cacheRoot}/dangling-cache.txt` })
      await session.writeTextFile({ content: "created", path: "dangling-cache.txt" })
      await expect(session.run({ command: `test -L ${cacheRoot}/dangling-cache.txt && cat ${cacheRoot}/missing-cache.txt` })).resolves.toMatchObject({ exitCode: 0, stdout: "created" })
      await session.run({ command: `mkdir ${cacheRoot}/directory.txt` })
      await expect(session.writeTextFile({ content: "not a directory", path: "directory.txt" })).rejects.toThrow("prepare directory.txt")
      await expect(session.writeTextFile({ content: "not a directory", path: "missing-directory/" })).rejects.toThrow("write missing-directory/")
      await expect(readdir(join(cacheRoot, "directory.txt"))).resolves.toEqual([])
      await expect(session.run({
        command: "printf changed > changed.txt && printf 'newly-ignored.txt\\n' >> .gitignore && rm deleted.txt",
        workingDirectory: join(cacheRoot, "workspace"),
      })).resolves.toMatchObject({ exitCode: 0 })
      await expect(readFile(join(workspace, "changed.txt"), "utf8")).resolves.toBe("changed")
      await expect(session.getPortUrl({ port: 3000, protocol: "ws" })).resolves.toBe("ws://127.0.0.1:3000")

      await session.destroy()
      await expect(readFile(join(cacheRoot, "cache.txt"))).rejects.toMatchObject({ code: "ENOENT" })
      await expect(readFile(join(workspace, ".env"), "utf8")).resolves.toBe("local")
      await expect(readFile(join(workspace, "newly-ignored.txt"), "utf8")).resolves.toBe("keep me")
      await expect(stat(join(workspace, "deleted.txt"))).rejects.toMatchObject({ code: "ENOENT" })
      await expect(readdir(workspace)).resolves.toEqual([".env", ".git", ".gitignore", "changed.txt", "newly-ignored.txt"])

      const workspaceCwd = await realpath(workspace)
      const invocations = (await readFile(log, "utf8")).trim().split("\n")
      const copies = invocations.filter(invocation => invocation.includes("|cp|"))
      expect(copies).toHaveLength(10)
      expect(copies.every(copy => copy.includes("--provider ssh --target linux --id static_test"))).toBe(true)
      expect(copies.filter(copy => copy.includes(`SANDBOX:${cacheRoot}/.vitehub-write-`))).toHaveLength(7)
      expect(invocations).not.toContain(expect.stringContaining("|tunnel|"))
      expect(invocations.every(invocation => invocation.startsWith(`${workspaceCwd}|`))).toBe(true)
      expect(invocations.every(invocation => !invocation.includes("--static-work-root"))).toBe(true)
      expect(invocations.find(invocation => invocation.includes("|warmup|"))).toContain("--reclaim")
    })
  }, 30_000)

  it("provisions the project toolchain in the shared target cache before requirements", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    const stateRoot = join(root, "state")
    await mkdir(bin)
    await writeProject(workspace, {
      ".node-version": fixtureNodeVersion,
      "package.json": { packageManager: `pnpm@${fixturePnpmVersion}` },
    })
    await fakeCrabbox(bin)
    await executable(bin, "node", "echo v0.0.0-host")
    const fixture = await startToolchainFixture()
    try {
      await withEnvironment({ ...fixture.environment, PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
        const sandbox = await resolveSandbox({
          cwd: workspace,
          runtime: createCrabboxRuntime({ network: "direct", profile: "babysitter", stateRoot }),
          toolchain: "project",
        }, {})
        expect(sandbox.plan.requirements.map(requirement => requirement.command)).toEqual(["node", "pnpm"])
        for (let index = 0; index < 2; index++) {
          const session = await sandbox.open()
          try {
            const result = await session.exec("sh", ["-c", "node -v && pnpm --version && command -v node"])
            expect(result.stdout.trim().split("\n")).toEqual([
              `v${fixtureNodeVersion}`,
              fixturePnpmVersion,
              join(stateRoot, "toolchains", `node-v${fixtureNodeVersion}-${hostPlatformSuffix()}`, "bin", "node"),
            ])
          }
          finally {
            await session.close()
          }
        }
        expect(fixture.count(`/dist/v${fixtureNodeVersion}/${fixture.nodeArchive}`)).toBe(1)
      })
    }
    finally {
      await fixture.close()
      await execFileAsync("chmod", ["-R", "u+w", stateRoot]).catch(() => undefined)
    }
  }, 30_000)

  it("tunnels Static SSH ports by default and reuses the forward", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    const log = join(root, "crabbox.log")
    const tunnelPid = join(root, "tunnel.pid")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({
      CRABBOX_TEST_LOG: log,
      CRABBOX_TEST_TUNNEL_PID: tunnelPid,
      PATH: `${bin}:${process.env.PATH || ""}`,
    }, async () => {
      const sandbox = await resolveSandbox({ runtime: createCrabboxRuntime({ profile: "babysitter" }), cwd: workspace }, {})
      const sessionHost = sandboxProvider(sandbox)
      const session = await sessionHost.createSession()

      const httpUrl = await session.getPortUrl({ port: 3000 })
      const wsUrl = await session.getPortUrl({ port: 3000, protocol: "ws" })
      expect(httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      expect(wsUrl).toBe(httpUrl.replace("http:", "ws:"))
      const pid = Number(await readFile(tunnelPid, "utf8"))
      await session.destroy()

      expect(() => process.kill(pid, 0)).toThrow()
      const tunnels = (await readFile(log, "utf8")).split("\n").filter(line => line.includes("|tunnel|"))
      expect(tunnels).toEqual([
        expect.stringContaining("|tunnel|--provider ssh --target linux --id static_test 3000"),
      ])
    })
  }, 30_000)

  it("claims each sibling workspace consistently", async () => {
    const root = await temporaryRoot()
    const workspaces = [join(root, "pr-1"), join(root, "pr-2")]
    const bin = join(root, "bin")
    const claim = join(root, "claim")
    const log = join(root, "crabbox.log")
    await Promise.all([...workspaces.map(workspace => mkdir(workspace)), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({
      CRABBOX_TEST_CLAIM: claim,
      CRABBOX_TEST_LOG: log,
      PATH: `${bin}:${process.env.PATH || ""}`,
    }, async () => {
      const sessions = await Promise.all(workspaces.map(async (workspace) => {
        const sandbox = await resolveSandbox({
          runtime: createCrabboxRuntime({ profile: "babysitter", reclaim: true }),
          cwd: workspace,
        }, {})
        return await sandboxProvider(sandbox).createSession()
      }))

      await Promise.all(sessions.map(session => session.destroy()))

      const invocations = (await readFile(log, "utf8")).trim().split("\n")
      const warmups = invocations.filter(invocation => invocation.includes("|warmup|"))
      expect(warmups).toHaveLength(2)
      expect(warmups.map(invocation => invocation.split("|", 1)[0]).sort()).toEqual((await Promise.all(workspaces.map(workspace => realpath(workspace)))).sort())
      expect(invocations.every(invocation => !invocation.includes("--static-work-root"))).toBe(true)
      expect(warmups.every(invocation => invocation.endsWith("--reclaim --timing-json"))).toBe(true)
    })
  }, 30_000)

  it("isolates concurrent sessions on a profile-configured Crabbox static host", async () => {
    const root = await temporaryRoot()
    const workspaces = [join(root, "pr-1"), join(root, "pr-2")]
    const bin = join(root, "bin")
    const staticIdLog = join(root, "static-ids.log")
    await Promise.all([...workspaces.map(workspace => mkdir(workspace)), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({
      CRABBOX_TEST_STATIC_ID_LOG: staticIdLog,
      PATH: `${bin}:${process.env.PATH || ""}`,
    }, async () => {
      const sessions = await Promise.all(workspaces.map(async (workspace) => {
        const sandbox = await resolveSandbox({
          runtime: createCrabboxRuntime({ profile: "babysitter", reclaim: true }),
          cwd: workspace,
        }, {})
        return await sandboxProvider(sandbox).createSession()
      }))

      await Promise.all(sessions.map(session => session.destroy()))
    })

    const ids = [...new Set((await readFile(staticIdLog, "utf8")).trim().split("\n"))]
    expect(ids).toHaveLength(2)
    expect(ids.every(id => /^vitehub-[0-9a-f-]{36}$/.test(id))).toBe(true)
  }, 30_000)

  it("serializes sessions that share an authoritative workspace", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({ runtime: createCrabboxRuntime({ profile: "babysitter" }), cwd: workspace }, {})
      const sessionHost = sandboxProvider(sandbox)
      const first = await sessionHost.createSession()
      let created = false
      const second = sessionHost.createSession().then((session) => {
        created = true
        return session
      })

      await new Promise(resolve => setTimeout(resolve, 20))
      expect(created).toBe(false)
      await first.destroy()
      await (await second).destroy()
    })
  }, 30_000)

  it("aborts while waiting for an authoritative workspace", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({ PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({ runtime: createCrabboxRuntime({ profile: "babysitter" }), cwd: workspace }, {})
      const sessionHost = sandboxProvider(sandbox)
      const first = await sessionHost.createSession()
      const controller = new AbortController()
      const second = sessionHost.createSession({ abortSignal: controller.signal })
      controller.abort(new Error("cancelled"))

      await expect(second).rejects.toThrow("cancelled")
      await first.destroy?.()
      await (await sessionHost.createSession()).destroy?.()
    })
  }, 30_000)

  it("removes the disposable cache when workspace sync fails", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    const log = join(root, "crabbox.log")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({ CRABBOX_TEST_LOG: log, PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({ runtime: createCrabboxRuntime({ profile: "babysitter" }), cwd: workspace }, {})
      const session = await sandboxProvider(sandbox).createSession()

      await expect(
        withEnvironment({ CRABBOX_TEST_FAIL_SYNC: "1" }, async () => await session.destroy?.()),
      ).rejects.toThrow()
      const commands = await readFile(log, "utf8")
      await expect(session.destroy()).rejects.toThrow()
      expect(await readFile(log, "utf8")).toBe(commands)
      const cleanup = commands.trim().split("\n").at(-1)
      expect(cleanup).toContain("rm -rf --")
      expect(cleanup).toContain("/tmp/vitehub-sandbox.")
    })
  }, 30_000)

  it("retries disposable cleanup after remote root removal fails and shares each attempt", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    const failureMarker = join(root, "fail-remove-once")
    const log = join(root, "crabbox.log")
    const stateLog = join(root, "state.log")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)

    await withEnvironment({
      CRABBOX_TEST_FAIL_REMOVE_ROOT_ONCE: failureMarker,
      CRABBOX_TEST_LOG: log,
      CRABBOX_TEST_STATE_LOG: stateLog,
      PATH: `${bin}:${process.env.PATH || ""}`,
    }, async () => {
      const sandbox = await resolveSandbox({ runtime: createCrabboxRuntime({ profile: "babysitter" }), cwd: workspace }, {})
      const sessionHost = sandboxProvider(sandbox)
      const session = await sessionHost.createSession()
      const first = session.destroy()
      const second = session.destroy()
      const failures = await Promise.allSettled([first, second])

      expect(failures).toEqual([
        { status: "rejected", reason: expect.any(Error) },
        { status: "rejected", reason: expect.any(Error) },
      ])
      await expect(stat(session.defaultWorkingDirectory)).resolves.toBeDefined()
      const stateHomes = [...new Set((await readFile(stateLog, "utf8")).trim().split("\n"))]
      expect(stateHomes).toHaveLength(1)
      await expect(stat(stateHomes[0]!)).resolves.toBeDefined()
      const firstCleanup = (await readFile(log, "utf8")).match(/\|run\|.*chmod -R u\+w --/g)
      expect(firstCleanup).toHaveLength(1)

      const retryFirst = session.destroy()
      const retrySecond = session.destroy()
      await expect(Promise.all([retryFirst, retrySecond])).resolves.toEqual([undefined, undefined])
      await expect(session.destroy()).resolves.toBeUndefined()
      await expect(stat(session.defaultWorkingDirectory)).rejects.toMatchObject({ code: "ENOENT" })
      await expect(stat(stateHomes[0]!)).rejects.toMatchObject({ code: "ENOENT" })
      const allCleanup = (await readFile(log, "utf8")).match(/\|run\|.*chmod -R u\+w --/g)
      expect(allCleanup).toHaveLength(2)
    })
  }, 30_000)

  it("isolates Crabbox state across concurrent session bootstrap", async () => {
    const root = await temporaryRoot()
    const workspaces = [join(root, "pr-1"), join(root, "pr-2")]
    const bin = join(root, "bin")
    const inheritedState = join(root, "inherited-state")
    const race = join(root, "copy-race")
    const stateLog = join(root, "state.log")
    await Promise.all([...workspaces.map(workspace => mkdir(workspace)), mkdir(bin), mkdir(inheritedState)])
    await fakeCrabbox(bin)

    await withEnvironment({
      CRABBOX_TEST_STATE_LOG: stateLog,
      CRABBOX_TEST_STATE_RACE: race,
      PATH: `${bin}:${process.env.PATH || ""}`,
      XDG_STATE_HOME: inheritedState,
    }, async () => {
      const sessions = await Promise.all(workspaces.map(async (workspace, index) => {
        const sandbox = await resolveSandbox({
          runtime: createCrabboxRuntime({ profile: "babysitter", reclaim: true }),
          cwd: workspace,
        }, {})
        return await sandboxProvider(sandbox).createSession({
          async onFirstCreate(session) {
            await session.writeTextFile({ content: `bootstrap-${index}`, path: "bootstrap.txt" })
          },
        })
      }))

      const stateHomes = [...new Set((await readFile(stateLog, "utf8")).trim().split("\n"))]
      expect(stateHomes).toHaveLength(2)
      expect(stateHomes).not.toContain(inheritedState)
      await expect(Promise.all(stateHomes.map(stateHome => stat(stateHome)))).resolves.toHaveLength(2)

      await Promise.all(sessions.map(session => session.destroy?.()))
      for (const stateHome of stateHomes) {
        await expect(stat(stateHome)).rejects.toMatchObject({ code: "ENOENT" })
      }
    })
  }, 30_000)

  it("stops boot when a direct requirement check fails", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    const bin = join(root, "bin")
    const stateLog = join(root, "state.log")
    await Promise.all([mkdir(workspace), mkdir(bin)])
    await fakeCrabbox(bin)
    await executable(bin, "gh", 'echo "token=$GH_TOKEN not logged in" >&2\nexit 1')

    await withEnvironment({ CRABBOX_TEST_STATE_LOG: stateLog, PATH: `${bin}:${process.env.PATH || ""}` }, async () => {
      const sandbox = await resolveSandbox({
        env: { GH_TOKEN: "crabbox-secret" },
        runtime: createCrabboxRuntime({ profile: "babysitter" }),
        requires: [{ name: "GitHub CLI", command: "gh", args: ["auth", "status"] }],
            cwd: workspace,
      }, {})
      const sessionHost = sandboxProvider(sandbox)
      const failure = await sessionHost.createSession().catch((error: unknown) => error as Error) as Error
      expect(failure.message).toContain('Sandbox requirement "GitHub CLI" failed: exit code 1')
      expect(failure.message).toContain("token=[redacted] not logged in")
      expect(failure.message).not.toContain("crabbox-secret")
        const [stateHome] = [...new Set((await readFile(stateLog, "utf8")).trim().split("\n"))]
      await expect(stat(stateHome)).rejects.toMatchObject({ code: "ENOENT" })
    })
  }, 30_000)

})

async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-test-"))
  roots.push(root)
  return root
}

async function fakeCrabbox(bin: string) {
  const command = join(bin, "crabbox")
  await writeFile(command,
    `#!/bin/sh
verb="$1"
shift
if [ -n "$CRABBOX_TEST_LOG" ]; then printf '%s|%s|%s\n' "$PWD" "$verb" "$*" >> "$CRABBOX_TEST_LOG"; fi
if [ -n "$CRABBOX_TEST_STATE_LOG" ]; then printf '%s\n' "$XDG_STATE_HOME" >> "$CRABBOX_TEST_STATE_LOG"; fi
if [ -n "$CRABBOX_TEST_STATIC_ID_LOG" ]; then printf '%s\n' "$CRABBOX_STATIC_ID" >> "$CRABBOX_TEST_STATIC_ID_LOG"; fi
case "$verb" in
  warmup)
    test "$CRABBOX_PROFILE" = babysitter || exit 20
    if [ -n "$CRABBOX_TEST_CLAIM" ]; then
      work_root=
      previous=
      for value in "$@"; do
        if [ "$previous" = --static-work-root ]; then work_root="$value"; break; fi
        previous="$value"
      done
      while ! mkdir "$CRABBOX_TEST_CLAIM.lock" 2>/dev/null; do sleep 0.01; done
      trap 'rmdir "$CRABBOX_TEST_CLAIM.lock"' EXIT
      if [ -f "$CRABBOX_TEST_CLAIM" ] && [ "$(cat "$CRABBOX_TEST_CLAIM")" != "$work_root" ]; then
        printf '%s\n' 'lease claim changed; retry' >&2
        exit 22
      fi
      printf '%s\n' "$work_root" > "$CRABBOX_TEST_CLAIM"
    fi
    printf '%s\n' '{"provider":"ssh","leaseId":"static_test","exitCode":0}' >&2
    ;;
  run)
    script=
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --shell ]; then shift; script="$1"; break; fi
      if [ "$1" = --script-stdin ]; then
        test -z "$CRABBOX_TEST_FAIL_SYNC" || exit 24
        exec /bin/sh
      fi
      shift
    done
    if [ -n "$CRABBOX_TEST_STATE_HOLDER" ]; then
      case "$script" in
        *VITEHUB_STATE_READY_*)
          printf '%s\n' "$$" > "$CRABBOX_TEST_STATE_HOLDER"
          exec /bin/sh -c "$script"
          ;;
      esac
    fi
    if [ -n "$CRABBOX_TEST_FAIL_REMOVE_ROOT_ONCE" ]; then
      case "$script" in
        *"chmod -R u+w --"*)
          if [ ! -e "$CRABBOX_TEST_FAIL_REMOVE_ROOT_ONCE" ]; then
            : > "$CRABBOX_TEST_FAIL_REMOVE_ROOT_ONCE"
            exit 25
          fi
          ;;
      esac
    fi
    /bin/sh -c "$script"
    ;;
  cp)
    if [ -n "$CRABBOX_TEST_STATE_RACE" ]; then
      mkdir -p "$CRABBOX_TEST_STATE_RACE" "$XDG_STATE_HOME"
      touch "$CRABBOX_TEST_STATE_RACE/$$"
      attempts=0
      while [ "$(find "$CRABBOX_TEST_STATE_RACE" -type f | wc -l | tr -d ' ')" -lt 2 ]; do
        attempts=$((attempts + 1))
        test "$attempts" -lt 500 || exit 22
        sleep 0.01
      done
      if ! mkdir "$XDG_STATE_HOME/copy.lock" 2>/dev/null; then
        printf '%s\n' 'lease claim changed; retry' >&2
        exit 23
      fi
      trap 'rmdir "$XDG_STATE_HOME/copy.lock"' EXIT
      sleep 0.05
    fi
    source=
    destination=
    for value in "$@"; do source="$destination"; destination="$value"; done
    source="\${source#SANDBOX:}"
    destination="\${destination#SANDBOX:}"
    /bin/cp "$source" "$destination"
    ;;
  tunnel)
    exec node -e 'const fs=require("node:fs");const net=require("node:net");if(process.env.CRABBOX_TEST_TUNNEL_PID)fs.writeFileSync(process.env.CRABBOX_TEST_TUNNEL_PID,String(process.pid));const server=net.createServer();server.listen(0,"127.0.0.1",()=>console.log("http://127.0.0.1:"+server.address().port))'
    ;;
  *) exit 21 ;;
esac
`,
  );
  await chmod(command, 0o755)
}

async function executable(bin: string, name: string, body: string) {
  const path = join(bin, name)
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
}

async function runGit(cwd: string, args: string[]) {
  await execFileAsync("git", args, { cwd })
}

async function withEnvironment<T>(environment: Record<string, string>, run: () => Promise<T>) {
  const original = Object.fromEntries(Object.keys(environment).map(name => [name, process.env[name]]))
  Object.assign(process.env, environment)
  try {
    return await run()
  }
  finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}
