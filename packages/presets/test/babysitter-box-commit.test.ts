import { chmod, lstat, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { useSandbox } from "@vite-hub/sandbox";
import { importSandboxCommit } from "../src/babysitter/box-commit.ts";
import { commitGitHubPullRequestWorkspace } from "../src/github/repair.ts";
import { importSandboxRepairFiles, importSandboxRepairWorkspace, publishSandboxDependencies } from "../src/babysitter/box-repair.ts";
import { createProviderHeadReader } from "../src/babysitter/checkout-watch.ts";
import { gitAsTest as git, tempDir } from "./support/git.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rm: vi.fn(actual.rm) };
});

async function fixture() {
  const root = await tempDir("babysitter-box-commit-");
  const checkout = join(root, "host");
  const remote = join(root, "sandbox");
  await git(root, "init", checkout);
  await writeFile(join(checkout, "source.txt"), "original\n");
  await git(checkout, "add", ".");
  await git(checkout, "commit", "-m", "base");
  const base = await git(checkout, "rev-parse", "HEAD");
  await git(root, "clone", checkout, remote);
  const [error, session] = await useSandbox(undefined, { driver: "trusted-host", cwd: remote }).open();
  if (error) throw error;
  onTestFinished(() => session.close());
  return { checkout, remote, base, session, signal: new AbortController().signal };
}

it("transfers binary files, executable files, symlinks and deletions without changing host Git metadata", async () => {
  const f = await fixture();
  await writeFile(join(f.remote, "binary.bin"), new Uint8Array([0, 255, 10]));
  await writeFile(join(f.remote, "run.sh"), "#!/bin/sh\nexit 0\n");
  await chmod(join(f.remote, "run.sh"), 0o755);
  await symlink("binary.bin", join(f.remote, "link"));
  await rm(join(f.remote, "source.txt"));
  await importSandboxRepairFiles(f.session, f.checkout, ["binary.bin", "run.sh", "link", "source.txt"], f.signal);
  expect(await readFile(join(f.checkout, "binary.bin"))).toEqual(Buffer.from([0, 255, 10]));
  expect((await lstat(join(f.checkout, "run.sh"))).mode & 0o111).toBe(0o111);
  expect((await lstat(join(f.checkout, "link"))).isSymbolicLink()).toBe(true);
  await expect(lstat(join(f.checkout, "source.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(f.base);
});

it("removes a previously imported untracked dependency file on the next Sandbox refresh", async () => {
  const f = await fixture();
  await writeFile(join(f.remote, "package.json"), JSON.stringify({ name: "temporary-dependency" }));
  await importSandboxRepairWorkspace(f.session, f.checkout, f.signal);
  expect(await readFile(join(f.checkout, "package.json"), "utf8")).toContain("temporary-dependency");
  await rm(join(f.remote, "package.json"));
  await importSandboxRepairWorkspace(f.session, f.checkout, f.signal);
  await expect(lstat(join(f.checkout, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(f.base);
});

it("reads a successive provider push from Git before its receipt replaces the first push", async () => {
  const f = await fixture();
  await writeFile(join(f.checkout, "source.txt"), "first repair\n");
  await git(f.checkout, "commit", "-am", "first repair");
  const firstHead = await git(f.checkout, "rev-parse", "HEAD");
  const readHead = createProviderHeadReader(() => f.checkout, () => firstHead);
  expect(await readHead()).toBe(firstHead);
  await writeFile(join(f.checkout, "source.txt"), "second repair\n");
  await git(f.checkout, "commit", "-am", "second repair");
  expect(await readHead()).toBe(await git(f.checkout, "rev-parse", "HEAD"));
  expect(await createProviderHeadReader(() => undefined, () => firstHead)()).toBe(firstHead);
  await expect(createProviderHeadReader(() => join(f.checkout, "missing"), () => firstHead)()).rejects.toThrow();
});

it("rejects host metadata paths and symlinked destination parents before copying Sandbox edits", async () => {
  const f = await fixture();
  await symlink(".git", join(f.checkout, "metadata"));
  await expect(importSandboxRepairFiles(f.session, f.checkout, [".git/config"], f.signal)).rejects.toThrow("inside the assigned checkout");
  await expect(importSandboxRepairFiles(f.session, f.checkout, ["metadata/config"], f.signal)).rejects.toThrow("parent must stay inside");
  expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(f.base);
});

it("publishes dependencies into the active Sandbox and removes obsolete root outputs", async () => {
  const f = await fixture();
  await mkdir(join(f.checkout, "node_modules", "example"), { recursive: true });
  await writeFile(join(f.checkout, "node_modules", "example", "index.js"), "export const ready = true\n");
  await writeFile(join(f.remote, ".pnp.cjs"), "old PnP output\n");
  await publishSandboxDependencies(f.session, f.checkout, f.signal);
  expect(await readFile(join(f.remote, "node_modules", "example", "index.js"), "utf8")).toContain("ready = true");
  await expect(lstat(join(f.remote, ".pnp.cjs"))).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([1, 2])("limits sandbox inspections to %i and removes stale dependencies in traversal order", async (inspectionConcurrency) => {
  const f = await fixture();
  for (const path of ["a/deep", "b", "c", ".yarn", ".git"]) {
    await mkdir(join(f.remote, path, "node_modules"), { recursive: true });
  }
  await symlink(".yarn", join(f.remote, "link"));
  const list = f.session.fs.list.bind(f.session.fs);
  let active = 0;
  let peak = 0;
  const listings = vi.spyOn(f.session.fs, "list").mockImplementation(async (path, options) => {
    peak = Math.max(peak, ++active);
    try { return await list(path, options); }
    finally { active--; }
  });
  const remove = vi.spyOn(f.session.fs, "rm");
  await publishSandboxDependencies({ ...f.session, inspectionConcurrency }, f.checkout, f.signal);
  expect(peak).toBe(inspectionConcurrency);
  expect(listings.mock.calls.map(([path]) => path)).not.toContain(join(f.session.cwd, "link"));
  expect(remove.mock.calls.map(([path]) => path).slice(-3)).toEqual(
    ["a/deep", "b", "c"].map(path => join(f.session.cwd, path, "node_modules")),
  );
  for (const path of [".yarn", ".git"]) expect((await lstat(join(f.remote, path, "node_modules"))).isDirectory()).toBe(true);
});

it("drains sibling listings and leaves dependencies alone when a sandbox disconnects", async () => {
  const f = await fixture();
  await mkdir(join(f.remote, "a"));
  await mkdir(join(f.remote, "b"));
  const list = f.session.fs.list.bind(f.session.fs);
  let finished = false;
  vi.spyOn(f.session.fs, "list").mockImplementation(async (path, options) => {
    if (path === join(f.session.cwd, "a")) throw new Error("disconnected");
    const result = await list(path, options);
    if (path === join(f.session.cwd, "b")) finished = true;
    return result;
  });
  const remove = vi.spyOn(f.session.fs, "rm");
  await expect(publishSandboxDependencies(f.session, f.checkout, f.signal)).rejects.toThrow("disconnected");
  expect(finished).toBe(true);
  expect(remove).not.toHaveBeenCalled();
});

it("lets a Sandbox session import the workspace and install dependencies itself", async () => {
  const f = await fixture();
  const importWorkspace = vi.fn(async () => {});
  const refreshDependencies = vi.fn(async () => {});
  const session = Object.assign(Object.create(f.session), { importWorkspace, refreshDependencies });
  await mkdir(join(f.checkout, "node_modules", "example"), { recursive: true });
  await writeFile(join(f.checkout, "untracked.txt"), "host only\n");
  await importSandboxRepairWorkspace(session, f.checkout, f.signal);
  await publishSandboxDependencies(session, f.checkout, f.signal);
  expect(importWorkspace).toHaveBeenCalledWith(f.checkout, f.signal);
  expect(refreshDependencies).toHaveBeenCalledWith(f.checkout, f.signal);
  await expect(lstat(join(f.remote, "untracked.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(lstat(join(f.remote, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("imports a remote repair commit before the Sandbox closes, including a second push", async () => {
  const f = await fixture();
  for (const contents of ["first repair\n", "second repair\n"]) {
    await writeFile(join(f.remote, "source.txt"), contents);
    await git(f.remote, "commit", "-am", "repair");
    const head = await git(f.remote, "rev-parse", "HEAD");
    expect(await git(f.checkout, "rev-parse", "HEAD")).not.toBe(head);
    await importSandboxCommit(f.session, f.checkout, f.base, f.signal);
    expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(head);
    expect(await git(f.checkout, "show", "HEAD:source.txt")).toBe(contents.trim());
    expect(await readFile(join(f.checkout, "source.txt"), "utf8")).toBe(contents);
  }
});

it("commits an uncommitted Sandbox edit after importing a different committed repair", async () => {
  const f = await fixture();
  await writeFile(join(f.remote, "source.txt"), "committed Sandbox repair\n");
  await git(f.remote, "commit", "-am", "Sandbox repair");
  const sandboxHead = await git(f.remote, "rev-parse", "HEAD");
  await writeFile(join(f.remote, "follow-up.txt"), "uncommitted Sandbox follow-up\n");
  await writeFile(join(f.checkout, "local-note.txt"), "keep unrelated host file\n");
  await importSandboxCommit(f.session, f.checkout, f.base, f.signal);
  await importSandboxRepairFiles(f.session, f.checkout, ["follow-up.txt"], f.signal);
  const repaired = await commitGitHubPullRequestWorkspace(f.checkout, { message: "Follow-up", paths: ["follow-up.txt"] }, { expectedHead: f.base, signal: f.signal });
  expect(await git(f.checkout, "rev-parse", `${repaired}^`)).toBe(sandboxHead);
  expect(await git(f.checkout, "show", "HEAD:source.txt")).toBe("committed Sandbox repair");
  expect(await git(f.checkout, "show", "HEAD:follow-up.txt")).toBe("uncommitted Sandbox follow-up");
  expect(await git(f.checkout, "diff", "--cached", "--name-only")).toBe("");
  expect(await readFile(join(f.checkout, "local-note.txt"), "utf8")).toBe("keep unrelated host file\n");
});

it("leaves the host HEAD unchanged when bundle transfer fails", async () => {
  const f = await fixture();
  await writeFile(join(f.remote, "source.txt"), "repair\n");
  await git(f.remote, "commit", "-am", "repair");
  const read = vi.spyOn(f.session.fs, "readFile").mockRejectedValueOnce(new Error("transfer failed"));
  await expect(importSandboxCommit(f.session, f.checkout, f.base, f.signal)).rejects.toThrow("transfer failed");
  expect(read).toHaveBeenCalled();
  expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(f.base);
  expect(await git(f.remote, "status", "--porcelain")).toBe("");
});

async function importedRepair() {
  const f = await fixture();
  await writeFile(join(f.remote, "source.txt"), "Sandbox repair\n");
  await git(f.remote, "commit", "-am", "Sandbox repair");
  await importSandboxCommit(f.session, f.checkout, f.base, f.signal);
  return f;
}

it.each([false, true])("skips an imported bundle without touching dirty host files (host follow-up: %s)", async followUp => {
  const f = await importedRepair();
  if (followUp) {
    await writeFile(join(f.checkout, "source.txt"), "host follow-up\n");
    await git(f.checkout, "commit", "-am", "host follow-up");
  }
  const latest = await git(f.checkout, "rev-parse", "HEAD");
  await writeFile(join(f.checkout, "source.txt"), "local edit\n");
  const read = vi.spyOn(f.session.fs, "readFile");
  await importSandboxCommit(f.session, f.checkout, f.base, f.signal);
  expect(read).not.toHaveBeenCalled();
  expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(latest);
  expect(await readFile(join(f.checkout, "source.txt"), "utf8")).toBe("local edit\n");
});

it("checks the prepared base locally even when both heads match", async () => {
  const f = await importedRepair();
  const head = await git(f.checkout, "rev-parse", "HEAD");
  await writeFile(join(f.checkout, ".git", "shallow"), head + "\n");
  await expect(importSandboxCommit(f.session, f.checkout, f.base, f.signal)).rejects.toThrow();
});

it.each(["Sandbox", "host", "abort"])("rejects a stale or cancelled import (%s)", async change => {
  const f = await importedRepair();
  const controller = new AbortController();
  let checkedBase = false;
  const exec: typeof f.session.exec = async (command, args, options) => {
    const result = await f.session.exec(command, args, options);
    if (args?.[0] === "merge-base") {
      checkedBase = true;
      if (change === "Sandbox") await git(f.remote, "commit", "--allow-empty", "-m", "new repair");
      if (change === "abort") controller.abort();
    }
    if (change === "host" && checkedBase && args?.[0] === "rev-parse") await git(f.checkout, "reset", "--hard", f.base);
    return result;
  };
  const result = importSandboxCommit({ ...f.session, exec }, f.checkout, f.base, controller.signal);
  if (change === "Sandbox") await expect(result).rejects.toThrow("HEAD changed");
  else if (change === "abort") await expect(result).rejects.toMatchObject({ name: "AbortError" });
  else await expect(result).rejects.toThrow();
});

it("rejects a divergent Sandbox commit instead of replacing an existing host repair", async () => {
  const f = await fixture();
  await writeFile(join(f.remote, "source.txt"), "Sandbox repair\n");
  await git(f.remote, "commit", "-am", "Sandbox repair");
  await writeFile(join(f.checkout, "source.txt"), "host repair\n");
  await git(f.checkout, "commit", "-am", "host repair");
  const latest = await git(f.checkout, "rev-parse", "HEAD");
  await expect(importSandboxCommit(f.session, f.checkout, f.base, f.signal)).rejects.toThrow();
  expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(latest);
});

it("rejects a repair that does not descend from the prepared HEAD", async () => {
  const f = await fixture();
  await git(f.remote, "checkout", "--orphan", "unrelated");
  await git(f.remote, "commit", "-m", "unrelated");
  await expect(importSandboxCommit(f.session, f.checkout, f.base, f.signal)).rejects.toThrow("Cannot export");
  expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(f.base);
});

it.each([
  { transferFails: false, localCleanupFails: false },
  { transferFails: false, localCleanupFails: true },
  { transferFails: true, localCleanupFails: false },
  { transferFails: true, localCleanupFails: true },
])("preserves the import result when cleanup fails ($transferFails, $localCleanupFails)", async ({ transferFails, localCleanupFails }) => {
  const f = await fixture();
  await writeFile(join(f.remote, "source.txt"), "repair\n");
  await git(f.remote, "commit", "-am", "repair");
  const head = await git(f.remote, "rev-parse", "HEAD");
  const failure = new Error("transfer failed");
  if (transferFails) vi.spyOn(f.session.fs, "readFile").mockRejectedValueOnce(failure);
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  if (localCleanupFails) vi.mocked(rm).mockImplementationOnce(async (path, options) => {
    await actual.rm(path, options);
    throw new Error("local cleanup failed");
  });
  const remove = vi.spyOn(f.session.fs, "rm").mockRejectedValueOnce(new Error("remote cleanup failed"));
  const result = importSandboxCommit(f.session, f.checkout, f.base, f.signal);
  if (transferFails) await expect(result).rejects.toBe(failure);
  else await expect(result).resolves.toBeUndefined();
  expect(remove).toHaveBeenCalledOnce();
  expect(await git(f.checkout, "rev-parse", "HEAD")).toBe(transferFails ? f.base : head);
});
