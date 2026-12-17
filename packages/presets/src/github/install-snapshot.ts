import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { chmod, copyFile, cp, lstat, mkdir, mkdtemp, readdir, readlink, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";
import { outputChangedMessage, publishOutputScript, yarnOutputChangedMessage, yarnOutputInvalidMessage } from "./install-snapshot-publish.injected.ts";

const yarnOutputs = new Set(["cache", "unplugged", "install-state.gz"]);
const rootOutputs = new Set([".pnp.cjs", ".pnp.loader.mjs", ".pnp.data.json"]);
const snapshotConcurrency = 24;

export interface GitHubInstallSnapshot {
  checkout: string;
  directory: string;
  identities: ReadonlyMap<string, { dev: string; ino: string }>;
  managedDirectories: ReadonlySet<string>;
  close(): Promise<void>;
}

interface PublishOperation {
  cwd: string;
  dev: string;
  ino: string;
  source: string;
  names: string[];
  yarn: boolean;
}

async function runBounded(start: (enqueue: (task: () => Promise<void>) => void) => void): Promise<void> {
  const queue: Array<(() => Promise<void>) | undefined> = [];
  let index = 0;
  let active = 0;
  let failure: unknown;
  let hasFailure = false;
  await new Promise<void>((resolve, reject) => {
    const drain = () => {
      if (hasFailure) {
        if (active === 0) reject(failure);
        return;
      }
      while (active < snapshotConcurrency && index < queue.length) {
        const task = queue[index]!;
        queue[index++] = undefined;
        active++;
        void task().then(() => {
          active--;
          drain();
        }, error => {
          active--;
          if (!hasFailure) {
            hasFailure = true;
            failure = error;
          }
          drain();
        });
      }
      if (active === 0) resolve();
    };
    start(task => {
      if (hasFailure) return;
      queue.push(task);
      drain();
    });
    drain();
  });
}

async function publishBatch(cwd: string, operations: readonly PublishOperation[], signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", publishOutputScript], {
      cwd,
      signal,
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      if (error === undefined) resolve();
      else reject(error);
    };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    child.stdin.on("error", () => undefined);
    child.on("error", error => finish(error));
    child.on("close", (code, exitSignal) => {
      if (code === 0) {
        finish();
        return;
      }
      if (signal?.aborted) {
        finish(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
        return;
      }
      const cause = new Error(stderr.trim() || `Publish helper exited with ${exitSignal ?? code}.`);
      if (stderr.includes(yarnOutputInvalidMessage)) {
        finish(presetsErrorDiagnostics.PRESETS_YARN_OUTPUT_INVALID({ cause }));
        return;
      }
      if (stderr.includes(outputChangedMessage) || stderr.includes(yarnOutputChangedMessage)) {
        finish(presetsErrorDiagnostics.PRESETS_INSTALL_OUTPUT_CHANGED({ cause }));
        return;
      }
      finish(cause);
    });
    child.stdin.end(JSON.stringify(operations));
  });
}

/** Copy mutable provider inputs into a private host directory before validation. */
export async function createGitHubInstallSnapshot(target: string): Promise<GitHubInstallSnapshot> {
  const checkout = await realpath(target);
  const directory = await mkdtemp(join(checkout, ".git", "vitehub-dependency-snapshot-"));
  const identities = new Map<string, { dev: string; ino: string }>();
  const managedDirectories = new Set([""]);
  try {
    const root = await lstat(checkout, { bigint: true });
    identities.set("", { dev: String(root.dev), ino: String(root.ino) });
    await runBounded(enqueue => {
      const copyDirectory = async (path: string): Promise<void> => {
        const sourceDirectory = path ? join(checkout, path) : checkout;
        const destinationDirectory = path ? join(directory, path) : directory;
        for (const entry of await readdir(sourceDirectory, { withFileTypes: true })) {
          if (entry.name === ".git") continue;
          if (entry.name === "node_modules") {
            managedDirectories.add(path);
            continue;
          }
          const child = path ? join(path, entry.name) : entry.name;
          if (!path && rootOutputs.has(entry.name) || path === ".yarn" && yarnOutputs.has(entry.name)) continue;
          const sourcePath = join(sourceDirectory, entry.name);
          const destinationPath = join(destinationDirectory, entry.name);
          enqueue(async () => {
            if (entry.isSymbolicLink()) {
              if (child === ".yarn") throw presetsErrorDiagnostics.PRESETS_YARN_OUTPUT_INVALID();
              await symlink(await readlink(sourcePath), destinationPath);
              return;
            }
            if (entry.isFile()) {
              if (child === ".yarn") throw presetsErrorDiagnostics.PRESETS_YARN_OUTPUT_INVALID();
              await copyFile(sourcePath, destinationPath, constants.COPYFILE_FICLONE);
              return;
            }
            const info = await lstat(sourcePath, { bigint: true });
            if (child === ".yarn" && !info.isDirectory()) throw presetsErrorDiagnostics.PRESETS_YARN_OUTPUT_INVALID();
            if (info.isDirectory()) {
              identities.set(child, { dev: String(info.dev), ino: String(info.ino) });
              await mkdir(destinationPath);
              enqueue(() => copyDirectory(child));
              return;
            }
            if (info.isSymbolicLink()) {
              await symlink(await readlink(sourcePath), destinationPath);
              return;
            }
            if (info.isFile()) {
              await copyFile(sourcePath, destinationPath, constants.COPYFILE_FICLONE);
              return;
            }
            await cp(sourcePath, destinationPath, { dereference: false, verbatimSymlinks: true });
          });
        }
      };
      enqueue(() => copyDirectory(""));
    });
    await chmod(directory, 0o700);
    return { checkout, directory, identities, managedDirectories, close: async () => await rm(directory, { recursive: true, force: true }) };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

/** Publish package-manager outputs without following replaced provider directories. */
export async function publishGitHubInstallSnapshot(snapshot: GitHubInstallSnapshot, signal?: AbortSignal): Promise<void> {
  let outputDirectory = snapshot.directory;
  let transfer: string | undefined;
  if (String((await lstat(outputDirectory, { bigint: true })).dev) !== snapshot.identities.get("")?.dev) {
    transfer = await mkdtemp(join(snapshot.checkout, ".git", "vitehub-dependency-output-"));
    try { await cp(outputDirectory, transfer, { recursive: true, dereference: false, verbatimSymlinks: true }); }
    catch (error) { await rm(transfer, { recursive: true, force: true }); throw error; }
    outputDirectory = transfer;
  }
  const managedDirectories = new Set(snapshot.managedDirectories);
  try {
    await runBounded(enqueue => {
      const visit = async (path: string): Promise<void> => {
        for (const entry of await readdir(join(outputDirectory, path), { withFileTypes: true })) {
          if (entry.name === "node_modules") managedDirectories.add(path);
          else if (!path && rootOutputs.has(entry.name) || path === ".yarn" && yarnOutputs.has(entry.name)) continue;
          else if (entry.isDirectory() || (!entry.isFile() && !entry.isSymbolicLink() && (await lstat(join(outputDirectory, path, entry.name))).isDirectory())) {
            const child = path ? join(path, entry.name) : entry.name;
            enqueue(() => visit(child));
          }
        }
      };
      enqueue(() => visit(""));
    });
    const operations: PublishOperation[] = [];
    for (const path of managedDirectories) {
      const identity = snapshot.identities.get(path);
      if (!identity) throw presetsErrorDiagnostics.PRESETS_INSTALL_OUTPUT_CHANGED();
      operations.push({
        cwd: join(snapshot.checkout, path),
        dev: identity.dev,
        ino: identity.ino,
        source: join(outputDirectory, path),
        names: path ? ["node_modules"] : ["node_modules", ...rootOutputs],
        yarn: false,
      });
    }
    const rootIdentity = snapshot.identities.get("");
    if (!rootIdentity) throw presetsErrorDiagnostics.PRESETS_INSTALL_OUTPUT_CHANGED();
    operations.push({
      cwd: snapshot.checkout,
      dev: rootIdentity.dev,
      ino: rootIdentity.ino,
      source: join(outputDirectory, ".yarn"),
      names: [...yarnOutputs],
      yarn: true,
    });
    await publishBatch(outputDirectory, operations, signal);
  }
  finally { if (transfer) await rm(transfer, { recursive: true, force: true }); }
}
