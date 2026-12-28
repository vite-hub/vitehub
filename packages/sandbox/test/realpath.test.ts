import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import type { SandboxFiles } from "../src/index.ts";
import { resolveSandbox } from "../src/internal/resolve.ts";
import { createSandboxSession, type RuntimeSession } from "../src/internal/session.ts";
import { createTrustedHostRuntime } from "../src/internal/trusted-host.ts";

const run = promisify(execFile);
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) await task();
});

async function temporaryDirectory() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "vitehub-realpath-")));
  cleanup.push(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

async function layout(root: string, outside: string) {
  await mkdir(join(root, "plugin/skills"), { recursive: true });
  await writeFile(join(root, "plugin/skills/SKILL.md"), "skill");
  await writeFile(join(outside, "secret.txt"), "secret");
  await symlink(join(root, "plugin/skills/SKILL.md"), join(root, "plugin/link"));
  await symlink(join(root, "plugin/link"), join(root, "plugin/chain"));
  await symlink("skills", join(root, "plugin/skills-dir"));
  await symlink(join(outside, "secret.txt"), join(root, "plugin/escape"));
  await symlink(join(root, "plugin/gone"), join(root, "plugin/dangling"));
}

async function expectRealPaths(fs: SandboxFiles, root: string, outside: string) {
  expect(fs.realpath).toBeTypeOf("function");
  const resolveReal = fs.realpath!;
  await expect(resolveReal(join(root, "plugin/skills/SKILL.md"))).resolves.toBe(join(root, "plugin/skills/SKILL.md"));
  await expect(resolveReal(join(root, "plugin/skills"))).resolves.toBe(join(root, "plugin/skills"));
  await expect(resolveReal(join(root, "plugin/link"))).resolves.toBe(join(root, "plugin/skills/SKILL.md"));
  await expect(resolveReal(join(root, "plugin/chain"))).resolves.toBe(join(root, "plugin/skills/SKILL.md"));
  await expect(resolveReal(join(root, "plugin/skills-dir/SKILL.md"))).resolves.toBe(join(root, "plugin/skills/SKILL.md"));
  await expect(resolveReal(join(root, "plugin/escape"))).resolves.toBe(join(outside, "secret.txt"));
  for (const missing of ["plugin/missing.md", "plugin/dangling"])
    await expect(resolveReal(join(root, missing))).rejects.toMatchObject({ code: "SANDBOX_FILE_NOT_FOUND" });
}

describe("SandboxFiles.realpath", () => {
  it("resolves files, directories and symlinks on the trusted host", async () => {
    const outside = await temporaryDirectory();
    const sandbox = await resolveSandbox({ runtime: createTrustedHostRuntime() }, {});
    const session = await sandbox.open();
    cleanup.push(() => session.close());
    const root = await session.fs.realpath!("workspace");
    await layout(root, outside);
    await expectRealPaths(session.fs, root, outside);
  });

  it("resolves through exec when the runtime has no native realpath", async () => {
    const root = await temporaryDirectory();
    const outside = await temporaryDirectory();
    await layout(root, outside);
    const commands: string[] = [];
    const runtime: RuntimeSession = {
      defaultWorkingDirectory: root,
      id: "exec-realpath",
      async existsFile() { return false; },
      async listFiles() { return []; },
      async makeDirectory() {},
      async readBinaryFile() { return null; },
      async removeFile() {},
      async run({ command, workingDirectory }) {
        commands.push(command);
        return await run("sh", ["-c", command], { cwd: workingDirectory }).then(
          ({ stderr, stdout }) => ({ exitCode: 0, stderr, stdout }),
          (error: { code: number, stderr: string, stdout: string }) => ({ exitCode: error.code, stderr: error.stderr, stdout: error.stdout }),
        );
      },
      async stop() {},
      async writeBinaryFile() {},
    };
    const session = createSandboxSession(runtime, {
      executionAuthority: {
        credentials: "unknown",
        environment: "selected",
        filesystem: { access: "read-write", scope: "sandbox" },
        isolation: "container",
        network: "unknown",
        processes: "arbitrary",
      },
    });
    await expectRealPaths(session.fs, root, outside);
    await expect(session.fs.realpath!("plugin/link")).resolves.toBe(join(root, "plugin/skills/SKILL.md"));
    expect(commands.length).toBeGreaterThan(0);
  });
});
