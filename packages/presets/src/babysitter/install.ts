import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { mapWithLimit } from "@vite-hub/internal/concurrency";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import type { BabysitterInstall } from "../babysitter.ts";
import { removeTree } from "../internal/remove-tree.ts";

const execFileAsync = promisify(execFile);
const environmentNames = /^(?:PATH|HOME|USER|LOGNAME|LANG|LC_[A-Z]+|TMPDIR|TERM|SHELL|COREPACK_[A-Z_]+|npm_config_[a-z_]+|PNPM_HOME)$/;
const exists = (path: string) => access(path).then(() => true, () => false);
const isAbortError = (error: unknown) => error instanceof Error && error.name === "AbortError";

/** What the host did before a pass. The worker reads it from `.git/vitehub-install.json`. */
export interface BabysitterInstallRecord {
  command: string;
  ok: boolean;
  /** pnpm tree cache result. `verify-failed` means a restored tree failed its offline check and got a clean install. */
  cache?: "hit" | "miss" | "restore-failed" | "verify-failed";
  exitCode?: unknown;
  output: string;
  durationMs: number;
  /** Time spent waiting for another pass that installed the same lockfile. */
  waitMs?: number;
  restoreMs?: number;
  installMs?: number;
  saveMs?: number;
}

async function detectInstallCommand(cwd: string): Promise<string[] | undefined> {
  if (await exists(join(cwd, "pnpm-lock.yaml"))) return ["pnpm", "install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts", "--ignore-pnpmfile", "--package-import-method=clone-or-copy"];
  if (await exists(join(cwd, "package-lock.json"))) return ["npm", "ci", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts"];
  if (await exists(join(cwd, "bun.lock")) || await exists(join(cwd, "bun.lockb"))) return ["bun", "install", "--frozen-lockfile", "--ignore-scripts"];
  if (!(await exists(join(cwd, "yarn.lock")))) return undefined;
  let manager = "";
  try {
    const manifest: unknown = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    manager = isRuntimeRecord(manifest) && hasRuntimeType(manifest.packageManager, "string") ? manifest.packageManager : "";
  } catch {
    // Missing or unreadable package.json falls back to default package manager detection.
  }
  return !manager || manager.startsWith("yarn@1.")
    ? ["yarn", "install", "--frozen-lockfile", "--ignore-scripts"]
    : ["yarn", "install", "--immutable", "--mode=skip-builds"];
}

const installKeyIoConcurrency = 32;
const treeCopyConcurrency = 6;
const rootInstallFiles = ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc"] as const;

function comparePathSegments(left: readonly string[], right: readonly string[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const order = left[index]!.localeCompare(right[index]!);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

/** Scope isolated pnpm trees to a repository and its lockfile, workspace manifests, config, patches and Node. */
export async function pnpmInstallKey(cwd: string, repository = cwd): Promise<string> {
  const hash = createHash("sha256").update("isolated-v2\0").update(repository).update("\0").update(process.version);
  const rootContentsPromise = Promise.all(rootInstallFiles.map(file => readFile(join(cwd, file)).catch(() => "")));
  const patchesPromise = readdir(join(cwd, "patches"), { recursive: true, withFileTypes: true }).catch(() => []);
  const manifestPaths: string[] = [];
  let frontier: string[] = [cwd];
  while (frontier.length) {
    const batches = await mapWithLimit(frontier, installKeyIoConcurrency, async (directory) => {
      const subdirs: string[] = [];
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) subdirs.push(path);
        else if (entry.name === "package.json" || entry.name === ".npmrc") manifestPaths.push(path);
      }
      return subdirs;
    });
    frontier = batches.flat();
  }
  const manifests = manifestPaths
    .map(path => {
      const rel = relative(cwd, path);
      return { path, rel, segments: rel.split(sep) };
    })
    .sort((left, right) => comparePathSegments(left.segments, right.segments));
  const [rootContents, manifestContents, patches] = await Promise.all([
    rootContentsPromise,
    mapWithLimit(manifests, installKeyIoConcurrency, entry => readFile(entry.path)),
    patchesPromise,
  ]);
  const patchFiles = patches.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
  const patchContents = await mapWithLimit(patchFiles, installKeyIoConcurrency, file => readFile(file));
  for (let index = 0; index < rootInstallFiles.length; index++) {
    hash.update(`\0${rootInstallFiles[index]!}\0`).update(rootContents[index]!);
  }
  for (let index = 0; index < manifests.length; index++) {
    hash.update(`\0${manifests[index]!.rel}\0`).update(manifestContents[index]!);
  }
  for (let index = 0; index < patchFiles.length; index++) {
    hash.update(`\0${relative(cwd, patchFiles[index]!)}\0`).update(patchContents[index]!);
  }
  return hash.digest("hex").slice(0, 32);
}

async function nodeModulesTrees(cwd: string): Promise<string[]> {
  const trees: string[] = [];
  let frontier: Array<{ directory: string; depth: number }> = [{ directory: "", depth: 0 }];
  while (frontier.length) {
    const batches = await mapWithLimit(frontier, installKeyIoConcurrency, async ({ directory, depth }) => {
      const next: Array<{ directory: string; depth: number }> = [];
      for (const entry of await readdir(join(cwd, directory), { withFileTypes: true }).catch(() => [])) {
        if (!entry.isDirectory() || entry.name === ".git") continue;
        const path = directory ? join(directory, entry.name) : entry.name;
        if (entry.name === "node_modules") trees.push(path);
        else if (depth < 4) next.push({ directory: path, depth: depth + 1 });
      }
      return next;
    });
    frontier = batches.flat();
  }
  return trees.sort();
}

async function removeNodeModules(cwd: string): Promise<void> {
  await mapWithLimit(await nodeModulesTrees(cwd), treeCopyConcurrency, tree => removeTree(join(cwd, tree)).catch(() => {}));
}

function untilSettled(running: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void running.then(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    });
  });
}

function resolveCache(install: BabysitterInstall, env: Record<string, string | undefined>) {
  const cache = isRuntimeRecord(install) ? install.cache : undefined;
  if (cache === false || process.platform !== "linux" || (isRuntimeRecord(install) && install.command)) return undefined;
  const configured = isRuntimeRecord(cache) ? cache : {};
  return {
    directory: configured.directory ?? (env.BABYSITTER_INSTALL_CACHE || join(tmpdir(), "vitehub-install-cache")),
    entries: configured.entries ?? Math.max(1, Math.floor(Number(env.BABYSITTER_INSTALL_CACHE_ENTRIES)) || 8),
    configured: configured.directory !== undefined || Boolean(env.BABYSITTER_INSTALL_CACHE),
  };
}

async function supportsReflinks(directory: string, destination: string): Promise<boolean> {
  const probe = join(directory, `.reflink-probe-${process.pid}-${Date.now()}`);
  const copy = join(destination, `.reflink-probe-${process.pid}-${Date.now()}.copy`);
  try {
    await mkdir(directory, { recursive: true });
    await mkdir(destination, { recursive: true });
    await writeFile(probe, "probe");
    await execFileAsync("cp", ["--reflink=always", probe, copy]);
    return true;
  } catch {
    return false;
  } finally {
    await rm(probe, { force: true }).catch(() => {});
    await rm(copy, { force: true }).catch(() => {});
  }
}

/**
 * Installs dependencies in a pass workspace before the provider starts. The install gets a
 * scrubbed environment without host credentials. A detected pnpm install on Linux reuses the
 * node_modules trees of an earlier pass with the same install key, when the cache directory supports
 * reflinks or is configured explicitly: the host copies them with independent writable inodes into
 * the workspace, as pnpm links its own store, and verifies them with a frozen offline install.
 * Passes that need the same key wait for the first install, then restore its trees.
 */
export function createBabysitterInstaller(install: BabysitterInstall, env: Record<string, string | undefined> = process.env, repository?: string) {
  const cache = resolveCache(install, env);
  const inFlight = new Map<string, Promise<void>>();
  const cacheUsable = new Map<number, Promise<boolean>>();
  const useCache = async (cwd: string) => {
    if (!cache) return false;
    if (cache.configured) return true;
    const device = (await stat(cwd)).dev;
    let usable = cacheUsable.get(device);
    if (!usable) {
      usable = supportsReflinks(cache.directory, cwd);
      cacheUsable.set(device, usable);
    }
    return usable;
  };

  async function restore(key: string, cwd: string, signal: AbortSignal): Promise<boolean> {
    if (!cache) return false;
    const entry = join(cache.directory, key);
    const trees: unknown = await readFile(join(entry, "trees.json"), "utf8").then(text => JSON.parse(text), () => undefined);
    if (!Array.isArray(trees) || !trees.every(tree => hasRuntimeType(tree, "string") && !isAbsolute(tree) && !tree.split(sep).includes(".."))) return false;
    if ((await mapWithLimit(trees, installKeyIoConcurrency, tree => exists(join(cwd, tree)))).some(Boolean)) return false;
    await mapWithLimit(trees, treeCopyConcurrency, async (tree) => {
      await mkdir(dirname(join(cwd, tree)), { recursive: true });
      await execFileAsync("cp", ["-a", "--reflink=auto", join(entry, "files", tree), join(cwd, tree)], { signal });
    });
    const now = new Date();
    await utimes(entry, now, now).catch(() => {});
    return true;
  }

  async function save(key: string, cwd: string): Promise<void> {
    if (!cache) return;
    const entry = join(cache.directory, key);
    if (await exists(entry)) return;
    const staging = `${entry}.${process.pid}.${Date.now()}`;
    try {
      const trees = await nodeModulesTrees(cwd);
      if (!trees.length) return;
      await mapWithLimit(trees, treeCopyConcurrency, async (tree) => {
        await mkdir(dirname(join(staging, "files", tree)), { recursive: true });
        await execFileAsync("cp", ["-a", "--reflink=auto", join(cwd, tree), join(staging, "files", tree)]);
      });
      await writeFile(join(staging, "trees.json"), JSON.stringify(trees));
      await rename(staging, entry);
    } catch {
      await removeTree(staging).catch(() => {});
      return;
    }
    const names = (await readdir(cache.directory).catch(() => [])).filter(name => /^[a-f0-9]{32}$/.test(name));
    const used = await Promise.all(names.map(async name => ({ name, at: (await stat(join(cache.directory, name)).catch(() => undefined))?.mtimeMs ?? 0 })));
    for (const old of used.sort((left, right) => right.at - left.at).slice(cache.entries)) {
      await removeTree(join(cache.directory, old.name)).catch(() => {});
    }
  }

  return async function installDependencies(cwd: string, signal: AbortSignal, nodeOptions?: string, repositoryIdentity = repository ?? cwd, prepared?: { command: string[]; env: NodeJS.ProcessEnv; fingerprint: string }): Promise<BabysitterInstallRecord | undefined> {
    if (install === false) return undefined;
    const custom = isRuntimeRecord(install) && install.command ? [install.command, ...install.args ?? []] : undefined;
    const command = custom ?? prepared?.command ?? await detectInstallCommand(cwd);
    if (!command?.[0]) return undefined;
    const program = command[0];
    const startedAt = Date.now();
    const environment = prepared && !custom ? { ...prepared.env, CI: "1", ...(nodeOptions ? { NODE_OPTIONS: nodeOptions } : {}) } : Object.fromEntries([
      ...Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && environmentNames.test(entry[0])),
      ...nodeOptions ? [["NODE_OPTIONS", nodeOptions]] : [],
      ["CI", "1"],
      ...custom ? [] : [["npm_config_ignore_scripts", "true"], ["YARN_ENABLE_SCRIPTS", "false"]],
    ]);
    const key = cache && (program === "pnpm" || program === "corepack" && command[1]?.startsWith("pnpm@")) && await useCache(cwd) ? await pnpmInstallKey(cwd, prepared ? `${repositoryIdentity}:${prepared.fingerprint}` : repositoryIdentity).catch(() => undefined) : undefined;
    let finishFlight: (() => void) | undefined;
    const releaseFlight = () => {
      if (!finishFlight || !key) return;
      inFlight.delete(key);
      finishFlight();
      finishFlight = undefined;
    };
    let waitMs: number | undefined;
    let restoreMs: number | undefined;
    let installMs: number | undefined;
    let saveMs: number | undefined;
    let cacheState: BabysitterInstallRecord["cache"];
    let args = command.slice(1);
    let ran = args;
    let outcome: { ok: boolean; exitCode?: unknown; output: string };
    const run = async (runArgs: string[]) => {
      ran = runArgs;
      return await execFileAsync(program, runArgs, { cwd, env: environment, signal, timeout: 15 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    };
    try {
      if (key) {
        const running = inFlight.get(key);
        if (running) {
          const waitStartedAt = Date.now();
          await untilSettled(running, signal);
          waitMs = Date.now() - waitStartedAt;
        }
        if (!inFlight.has(key)) inFlight.set(key, new Promise<void>(resolve => { finishFlight = resolve }));
        const restoreStartedAt = Date.now();
        try {
          if (await restore(key, cwd, signal)) {
            cacheState = "hit";
            args = args.includes("--prefer-offline") ? args.map(value => value === "--prefer-offline" ? "--offline" : value) : [...args, "--offline"];
          } else cacheState = "miss";
        } catch (error) {
          if (isAbortError(error) || signal.aborted) throw error;
          cacheState = "restore-failed";
          await removeNodeModules(cwd);
        }
        restoreMs = Date.now() - restoreStartedAt;
      }
      const installStartedAt = Date.now();
      try {
        let result;
        try {
          result = await run(args);
        } catch (error) {
          if (cacheState !== "hit" || isAbortError(error) || signal.aborted) throw error;
          cacheState = "verify-failed";
          await removeNodeModules(cwd);
          result = await run(command.slice(1));
        }
        installMs = Date.now() - installStartedAt;
        outcome = { ok: true, output: String(result.stdout).slice(-2000) };
        if (key && cacheState !== "hit") {
          const saveStartedAt = Date.now();
          await save(key, cwd).catch(() => {});
          saveMs = Date.now() - saveStartedAt;
        }
      } catch (error) {
        if (isAbortError(error) || signal.aborted) throw error;
        const failure = isRuntimeRecord(error) ? error : {};
        outcome = { ok: false, exitCode: failure.code, output: `${String(failure.stdout ?? "").slice(-2000)}\n${String(failure.stderr ?? error).slice(-4000)}` };
      }
    } finally {
      releaseFlight();
    }
    return { command: [program, ...ran].join(" "), ...outcome, cache: cacheState, durationMs: Date.now() - startedAt, waitMs, restoreMs, installMs, saveMs };
  };
}
