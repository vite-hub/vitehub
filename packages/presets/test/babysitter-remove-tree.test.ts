import { createHook } from "node:async_hooks";
import { existsSync } from "node:fs";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPullRequestWorkspaces } from "../src/babysitter/pr-workspaces.ts";
import { removeTree, removeTrees } from "../src/internal/remove-tree.ts";
import { tempDir } from "./support/git.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const fileCount = 300;

async function writeTree(directory: string) {
  for (let index = 0; index < fileCount; index++) {
    const folder = join(directory, "node_modules", `package-${index % 30}`);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `file-${index}.js`), "");
  }
}

async function countThreadPoolFileRequests(run: () => Promise<unknown>): Promise<number> {
  let count = 0;
  const hook = createHook({ init(_id, type) { if (type.startsWith("FSREQ")) count++; } }).enable();
  try { await run(); }
  finally { hook.disable(); }
  return count;
}

describe("Babysitter tree removal", () => {
  it("removes a finished PR's workspace without a file request for each of its files", async () => {
    const root = await tempDir("vitehub-remove-tree-sweep-");
    const pool = createPullRequestWorkspaces({ root });
    const entry = await pool.acquire("acme/app", 1);
    await writeTree(entry.work);
    await entry.record({ head: "a".repeat(40), ok: true });
    await entry.release();
    await mkdir(join(root, ".trash-acme+app+2-interrupted"));
    await writeTree(join(root, ".trash-acme+app+2-interrupted"));

    let removed: { name: string; reason: string }[] = [];
    const requests = await countThreadPoolFileRequests(async () => { removed = (await pool.sweep(async () => "terminal")).removed; });

    expect(removed).toEqual([{ name: "acme+app+1", reason: "terminal" }]);
    expect(existsSync(join(root, "acme+app+1"))).toBe(false);
    expect(existsSync(join(root, ".trash-acme+app+2-interrupted"))).toBe(false);
    expect(requests).toBeLessThan(fileCount);
  });

  it("removes links without following them, a path that starts with a dash, and ignores a missing path", async () => {
    const root = await tempDir("vitehub-remove-tree-links-");
    await mkdir(join(root, "outside"));
    await writeFile(join(root, "outside", "keep"), "x");
    await mkdir(join(root, "-rf", "nested"), { recursive: true });
    await symlink(join(root, "outside"), join(root, "-rf", "nested", "directory-link"));
    await symlink(join(root, "outside", "keep"), join(root, "-rf", "file-link"));
    await symlink(join(root, "outside"), join(root, "link"));

    const cwd = process.cwd();
    process.chdir(root);
    try { await removeTree("-rf"); }
    finally { process.chdir(cwd); }
    await removeTree(join(root, "link"));
    await removeTree(join(root, "missing"));

    expect(existsSync(join(root, "-rf"))).toBe(false);
    expect(existsSync(join(root, "link"))).toBe(false);
    expect(existsSync(join(root, "outside", "keep"))).toBe(true);
  });

  it("batches hundreds of sibling trees instead of starting one process per entry", async () => {
    const root = await tempDir("vitehub-remove-siblings-");
    const paths = Array.from({ length: 600 }, (_, index) => join(root, `folder ${index}`));
    await Promise.all(paths.map(path => mkdir(path)));
    let children = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROCESSWRAP") children++; } }).enable();
    try { await removeTrees(paths); }
    finally { hook.disable(); }
    expect(paths.some(path => existsSync(path))).toBe(false);
    expect(children).toBeGreaterThan(0);
    expect(children).toBeLessThan(10);
  });

  it("removes the tree in this process on a host without an rm program", async () => {
    const root = await tempDir("vitehub-remove-tree-no-rm-");
    await mkdir(join(root, "bin"));
    await writeTree(join(root, "tree"));
    vi.stubEnv("PATH", join(root, "bin"));

    const requests = await countThreadPoolFileRequests(() => removeTree(join(root, "tree")));

    expect(existsSync(join(root, "tree"))).toBe(false);
    expect(requests).toBeGreaterThan(fileCount);
  });

  it.skipIf(process.getuid?.() === 0)("rejects when the tree cannot be removed", async () => {
    const root = await tempDir("vitehub-remove-tree-denied-");
    await mkdir(join(root, "locked", "tree"), { recursive: true });
    await writeFile(join(root, "locked", "tree", "file"), "x");
    await chmod(join(root, "locked"), 0o555);
    try {
      await expect(removeTree(join(root, "locked", "tree"))).rejects.toMatchObject({ code: "EACCES" });
      expect(existsSync(join(root, "locked", "tree"))).toBe(true);
    } finally {
      await chmod(join(root, "locked"), 0o755);
    }
  });
});
