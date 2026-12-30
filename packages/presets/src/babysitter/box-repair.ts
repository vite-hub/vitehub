import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative } from "node:path";
import { promisify } from "node:util";
import { mapWithLimit } from "@vite-hub/internal/concurrency";
import type { SandboxSession } from "@vite-hub/sandbox";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";

const exec = promisify(execFile);
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith("../") && !isAbsolute(part) && !part.split(/[\\/]/).includes(".git");
};
const repairPaths = (paths: readonly string[]) => {
  if (paths.some(path => !path || isAbsolute(path) || path.split(/[\\/]/).some(part => part === ".." || part === ".git") || path === "." || path.includes("\0"))) {
    throw presetsErrorDiagnostics.PRESETS_SANDBOX_REPAIR_PATH_INVALID();
  }
};
async function sandboxCommand(session: SandboxSession, command: string, args: string[], signal: AbortSignal) {
  const result = await session.exec(command, args, { signal });
  if (!result.ok) throw presetsErrorDiagnostics.PRESETS_SANDBOX_SYNC_FAILED({ stderr: result.stderr });
  return result.stdout;
}
async function sandboxParent(session: SandboxSession, path: string, signal: AbortSignal) {
  let parent = session.cwd;
  for (const part of path.split("/").slice(0, -1)) {
    if (!part || part === ".") continue;
    const entry = (await session.fs.list(parent, { signal })).find(entry => posix.basename(entry.path) === part);
    if (!entry) return false;
    if (entry.type !== "directory") throw presetsErrorDiagnostics.PRESETS_SANDBOX_REPAIR_PARENT_INVALID();
    parent = posix.join(parent, part);
  }
  return true;
}

/** Copy named provider edits before the host stages and validates its protected index. */
export async function importSandboxRepairFiles(session: SandboxSession, checkout: string, paths: readonly string[], signal: AbortSignal): Promise<void> {
  repairPaths(paths);
  const root = await realpath(checkout);
  for (const path of paths) {
    signal.throwIfAborted();
    const destination = join(root, path);
    let parent = dirname(destination);
    while (!await lstat(parent).catch(() => undefined)) parent = dirname(parent);
    if (!inside(root, await realpath(parent))) throw presetsErrorDiagnostics.PRESETS_SANDBOX_REPAIR_DESTINATION_OUTSIDE();
    const remote = posix.join(session.cwd, path);
    const entry = await sandboxParent(session, path, signal)
      ? (await session.fs.list(posix.dirname(remote), { signal })).find(entry => posix.basename(entry.path) === posix.basename(remote))
      : undefined;
    if (entry?.type === "directory") throw presetsErrorDiagnostics.PRESETS_SANDBOX_REPAIR_PATH_DIRECTORY();
    const contents = entry?.type === "file" ? await session.fs.readFile(remote, { signal }) : undefined;
    if (entry?.type === "file" && !contents) throw presetsErrorDiagnostics.PRESETS_SANDBOX_REPAIR_FILE_MISSING();
    const link = entry?.type === "symlink"
      ? (await sandboxCommand(session, "sh", ["-c", 'readlink "$1"', "sh", remote], signal)).replace(/\n$/, "") : undefined;
    const mode = entry?.type === "file"
      ? await sandboxCommand(session, "sh", ["-c", 'if test -x "$1"; then printf 755; else printf 644; fi', "sh", remote], signal) : undefined;
    await mkdir(dirname(destination), { recursive: true });
    if (!inside(root, await realpath(dirname(destination)))) throw presetsErrorDiagnostics.PRESETS_SANDBOX_REPAIR_DESTINATION_CHANGED();
    await rm(destination, { force: true });
    if (link !== undefined) await symlink(link, destination);
    else if (contents) { await writeFile(destination, contents); await chmod(destination, mode === "755" ? 0o755 : 0o644); }
  }
}

/** Refresh uses the Sandbox's current source graph, including new and deleted files. */
export async function importSandboxRepairWorkspace(session: SandboxSession, checkout: string, signal: AbortSignal): Promise<void> {
  if (session.importWorkspace) return await session.importWorkspace(checkout, signal)
  const remote = await sandboxCommand(session, "git", ["-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], signal);
  const local = (await exec("git", ["-C", checkout, "-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], { signal })).stdout;
  await importSandboxRepairFiles(session, checkout, [...new Set([...remote.split("\0"), ...local.split("\0")].filter(Boolean))], signal);
}

/** Return installed artifacts to the live Sandbox without copying protected host Git state. */
export async function publishSandboxDependencies(session: SandboxSession, checkout: string, signal: AbortSignal): Promise<void> {
  if (session.refreshDependencies) return await session.refreshDependencies(checkout, signal)
  const { readdir } = await import("node:fs/promises");
  const outputs = new Set(["node_modules", ".pnp.cjs", ".pnp.loader.mjs", ".pnp.data.json", ".yarn/cache", ".yarn/unplugged", ".yarn/install-state.gz"]);
  async function visit(path: string) {
    for (const entry of await readdir(join(checkout, path), { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === ".yarn") continue;
      const child = path ? `${path}/${entry.name}` : entry.name;
      if (entry.name === "node_modules") outputs.add(child);
      else if (entry.isDirectory()) await visit(child);
    }
  }
  await visit("");
  const limit = Math.max(1, Math.min(8, session.inspectionConcurrency ?? 8));
  type Directory = { path: string; children: (Directory | string)[] };
  const root: Directory = { path: "", children: [] };
  let level = [root];
  while (level.length) {
    const batches = await mapWithLimit(level, limit, async ({ path, children }) => {
      signal.throwIfAborted();
      const directories: Directory[] = [];
      for (const entry of await session.fs.list(posix.join(session.cwd, path), { signal })) {
        const name = posix.basename(entry.path);
        if (name === ".git" || name === ".yarn") continue;
        const child = path ? `${path}/${name}` : name;
        if (name === "node_modules") children.push(child);
        else if (entry.type === "directory") {
          const directory = { path: child, children: [] };
          children.push(directory);
          directories.push(directory);
        }
      }
      return directories;
    });
    level = batches.flat();
  }
  function collect({ children }: Directory) {
    for (const child of children) {
      if (typeof child === "string") outputs.add(child);
      else collect(child);
    }
  }
  collect(root);
  signal.throwIfAborted();
  const present: string[] = [];
  for (const path of outputs) {
    if (await lstat(join(checkout, path)).catch(() => undefined)) present.push(path);
    if (await sandboxParent(session, path, signal)) await session.fs.rm(posix.join(session.cwd, path), { recursive: true, signal });
  }
  if (!present.length) return;
  const directory = await mkdtemp(join(checkout, ".git", "vitehub-sandbox-dependencies-"));
  const remote = posix.join(session.cwd, ".git", posix.basename(directory) + ".tar");
  try {
    const archive = join(directory, "dependencies.tar");
    await exec("tar", ["-C", checkout, "-cf", archive, "--", ...present], { signal });
    await session.fs.writeFile(remote, await readFile(archive), { signal });
    await sandboxCommand(session, "tar", ["-C", session.cwd, "--no-same-owner", "-xf", remote], signal);
  } finally {
    await rm(directory, { recursive: true, force: true });
    await session.fs.rm(remote, { signal }).catch(() => {});
  }
}
