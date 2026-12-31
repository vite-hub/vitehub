import { execFile } from "node:child_process";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { writeFiles } from "./support/fs.ts";
import { tempRoot } from "./support/temp-root.ts";
import { isExcludedSandboxPath, listCommandFiles, normalizeExcludedSandboxPaths, statCommandFile } from "../src/internal/file-listing.ts";

const execFileAsync = promisify(execFile);

function listingFailure(result: { stderr: string }) {
  return new Error(result.stderr);
}

it("matches normalized sandbox exclusions only at whole path boundaries", () => {
  const excluded = normalizeExcludedSandboxPaths(["./pkg/../lib/", "../out", "/box/a", "."]);
  for (const path of ["lib", "./lib/file", "../out/file", "/box/b/../a/file", "."])
    expect(isExcludedSandboxPath(path, excluded)).toBe(true);
  for (const path of ["library", "/lib/file", "../outside", "/box/ab", "./other"])
    expect(isExcludedSandboxPath(path, excluded)).toBe(false);
  const root = normalizeExcludedSandboxPaths(["/"]);
  expect(isExcludedSandboxPath("relative", root)).toBe(true);
  expect(isExcludedSandboxPath("/box", root)).toBe(true);
});

describe("command-backed Sandbox file listing", () => {
  it("owns recursive traversal, entry types, ordering, and literal paths", async () => {
    const root = await tempRoot("vitehub-listing-");
    const directory = join(root, "with 'quote");
    const file = join(directory, "with\ttab\nand newline");
    await writeFiles(directory, {
      "with\ttab\nand newline": "payload",
      "nested/child": "child",
    });
    await symlink(file, join(directory, "link"));
    const run = async (options: { abortSignal?: AbortSignal; command: string }) => {
      const result = await execFileAsync("sh", ["-c", options.command], { signal: options.abortSignal });
      return { ...result, exitCode: 0 };
    };
    const listed = await listCommandFiles(run, { path: directory }, listingFailure);
    expect(listed).toEqual([
      { path: join(directory, "link"), size: undefined, type: "symlink" },
      { path: join(directory, "nested"), size: undefined, type: "directory" },
      { path: file, size: 7, type: "file" },
    ].sort((left, right) => left.path.localeCompare(right.path)));
    const recursive = await listCommandFiles(run, { path: directory, recursive: true }, listingFailure);
    expect(recursive).toContainEqual({ path: join(directory, "nested", "child"), size: 5, type: "file" });
    expect(recursive.map(entry => entry.path)).toEqual(recursive.map(entry => entry.path).toSorted((left, right) => left.localeCompare(right)));
  });

  it("omits unreachable find predicates without pruning similarly named siblings", async () => {
    const root = await tempRoot("vitehub-listing-depth-");
    await writeFiles(root, { "a/nested/hidden": "", "ab/hidden": "", "ab/visible": "", "z": "" });
    const commands: string[] = [];
    const run = async ({ command }: { command: string }) => {
      commands.push(command);
      const result = await execFileAsync("sh", ["-c", command], { cwd: root });
      return { ...result, exitCode: 0 };
    };
    const options = { path: ".", exclude: ["a/nested/hidden", "ab/hidden", "./a/"] };
    const shallow = await listCommandFiles(run, options, listingFailure);
    expect(shallow.map(entry => entry.path)).toEqual(["./ab", "./z"]);
    expect(commands[0]?.match(/-path /g)).toHaveLength(1);
    const recursive = await listCommandFiles(run, { ...options, recursive: true }, listingFailure);
    expect(recursive.map(entry => entry.path)).toEqual(["./ab", "./ab/visible", "./z"]);
    expect(commands[1]?.match(/-path /g)).toHaveLength(2);
  });

  it("keeps transport failures and cancellation at the adapter seam", async () => {
    const failure = new Error("provider listing failure");
    await expect(listCommandFiles(
      async () => ({ exitCode: 1, stderr: "denied", stdout: "" }),
      { path: "/workspace" },
      () => failure,
    )).rejects.toBe(failure);
    const reason = new Error("cancel listing");
    await expect(listCommandFiles(
      async () => { throw new Error("must not execute"); },
      { abortSignal: AbortSignal.abort(reason), path: "/workspace" },
      listingFailure,
    )).rejects.toBe(reason);
  });

  it("rejects incomplete transport records", async () => {
    await expect(listCommandFiles(
      async () => ({ exitCode: 0, stderr: "", stdout: "invalid\0" }),
      { path: "/workspace" },
      listingFailure,
    )).rejects.toThrow("invalid file entry");
  });

  it("prunes excluded nested, relative, space, symlink, and wildcard-named paths in one find command", async () => {
    const root = await tempRoot("vitehub-listing-prune-");
    await writeFiles(root, {
      ".git/objects/pack": "pack",
      "node_modules/pkg/index.js": "export {}",
      "dir [1]/secret.txt": "secret",
      "dir 1": "keep-literal",
      "dir with space/nested/skip/deep.txt": "deep",
      "dir with space/nested/keep.txt": "keep",
      "a*b/hidden.txt": "hidden",
      "axb/visible.txt": "visible",
    });
    await symlink(join(root, ".git"), join(root, "link-to-git"));

    let calls = 0;
    const run = async (options: { abortSignal?: AbortSignal; command: string; workingDirectory?: string }) => {
      calls++;
      const result = await execFileAsync("sh", ["-c", options.command], {
        cwd: options.workingDirectory,
        signal: options.abortSignal,
      });
      return { ...result, exitCode: 0 };
    };

    const listed = await listCommandFiles(run, {
      exclude: [
        join(root, ".git"),
        `${join(root, "node_modules")}/`,
        join(root, "dir [1]"),
        join(root, "dir with space/nested/skip"),
        join(root, "a*b"),
      ],
      path: root,
      recursive: true,
    }, listingFailure);

    expect(calls).toBe(1);
    const paths = listed.map(entry => entry.path);
    expect(paths).toContain(join(root, "dir 1"));
    expect(paths).toContain(join(root, "dir with space/nested/keep.txt"));
    expect(paths).toContain(join(root, "axb/visible.txt"));
    expect(paths).toContain(join(root, "link-to-git"));
    expect(paths.some(path => path.includes(".git"))).toBe(false);
    expect(paths.some(path => path.includes("node_modules"))).toBe(false);
    expect(paths.some(path => path.includes("dir [1]"))).toBe(false);
    expect(paths.some(path => path.includes("nested/skip"))).toBe(false);
    expect(paths.some(path => path.includes("a*b"))).toBe(false);

    calls = 0;
    const relativeRun = async (options: { abortSignal?: AbortSignal; command: string }) => {
      calls++;
      const result = await execFileAsync("sh", ["-c", options.command], {
        cwd: root,
        signal: options.abortSignal,
      });
      return { ...result, exitCode: 0 };
    };
    const relative = await listCommandFiles(relativeRun, {
      exclude: [".git", "node_modules", "dir [1]", "a*b", "dir with space/nested/skip"],
      path: ".",
      recursive: true,
    }, listingFailure);
    expect(calls).toBe(1);
    expect(relative.map(entry => entry.path)).toContain("./dir 1");
    expect(relative.map(entry => entry.path)).toContain("./axb/visible.txt");
    expect(relative.map(entry => entry.path).some(path => path.includes(".git") || path.includes("node_modules") || path.includes("dir [1]") || path.includes("a*b"))).toBe(false);

    calls = 0;
    await expect(listCommandFiles(run, {
      exclude: ["/"],
      path: root,
      recursive: true,
    }, listingFailure)).resolves.toEqual([]);
    expect(calls).toBe(0);
  });

  it("stats a single file, directory, symlink, dangling symlink, root, and missing path without following symlinks", async () => {
    const root = await tempRoot("vitehub-stat-");
    const directory = join(root, "with 'quote");
    const file = join(directory, "with\ttab\nand newline");
    await writeFiles(directory, {
      "with\ttab\nand newline": "payload",
      "-dash.txt": "123",
      "nested/child": "child",
    });
    const link = join(directory, "link");
    const dangling = join(directory, "dangling");
    await symlink(file, link);
    await symlink(join(directory, "missing-target"), dangling);

    const run = async (options: { abortSignal?: AbortSignal; command: string; workingDirectory?: string }) => {
      try {
        const result = await execFileAsync("sh", ["-c", options.command], {
          cwd: options.workingDirectory,
          signal: options.abortSignal,
        });
        return { ...result, exitCode: 0 };
      } catch (error) {
        const failed = error as { code?: number; stderr?: string; stdout?: string };
        return { exitCode: failed.code ?? 1, stderr: failed.stderr ?? "", stdout: failed.stdout ?? "" };
      }
    };

    await expect(statCommandFile(run, { path: file }, listingFailure)).resolves.toEqual({
      path: file,
      size: 7,
      type: "file",
    });
    await expect(statCommandFile(run, { path: join(directory, "nested") }, listingFailure)).resolves.toEqual({
      path: join(directory, "nested"),
      size: undefined,
      type: "directory",
    });
    await expect(statCommandFile(run, { path: link }, listingFailure)).resolves.toEqual({
      path: link,
      size: undefined,
      type: "symlink",
    });
    await expect(statCommandFile(run, { path: dangling }, listingFailure)).resolves.toEqual({
      path: dangling,
      size: undefined,
      type: "symlink",
    });
    await expect(statCommandFile(run, { path: "/" }, listingFailure)).resolves.toEqual({
      path: "/",
      size: undefined,
      type: "directory",
    });
    await expect(statCommandFile(
      options => run({ ...options, workingDirectory: directory }),
      { path: "-dash.txt" },
      listingFailure,
    )).resolves.toEqual({
      path: "-dash.txt",
      size: 3,
      type: "file",
    });
    await expect(statCommandFile(run, { path: join(directory, "missing") }, listingFailure)).resolves.toBeNull();
    await expect(statCommandFile(run, { path: join(file, "not-a-dir") }, listingFailure)).resolves.toBeNull();

    const failure = new Error("provider stat failure");
    await expect(statCommandFile(
      async () => ({ exitCode: 1, stderr: "denied", stdout: "" }),
      { path: "/workspace/a.txt" },
      () => failure,
    )).rejects.toBe(failure);

    const reason = new Error("cancel stat");
    await expect(statCommandFile(
      async () => { throw new Error("must not execute"); },
      { abortSignal: AbortSignal.abort(reason), path: "/workspace/a.txt" },
      listingFailure,
    )).rejects.toBe(reason);

    await expect(statCommandFile(
      async () => ({ exitCode: 0, stderr: "", stdout: "invalid\0" }),
      { path: "/workspace/a.txt" },
      listingFailure,
    )).rejects.toThrow("invalid file entry");
  });
});
