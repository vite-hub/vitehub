import { posix } from "node:path";

import type { SandboxFileEntry } from "../index.ts";
import { sandboxErrorDiagnostics } from "../error-diagnostics.ts";
import { shellQuote } from "@vite-hub/internal/shell-quote";
import type { RuntimeSession } from "./session.ts";

type CommandResult = Awaited<ReturnType<RuntimeSession["run"]>>;

export function normalizeSandboxPath(path: string): string {
  const normalized = posix.normalize(path);
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

export function normalizeExcludedSandboxPaths(excluded?: readonly string[]): ReadonlySet<string> {
  const unique = new Set<string>();
  for (const item of excluded ?? []) unique.add(normalizeSandboxPath(item));
  return unique;
}

export function isExcludedSandboxPath(path: string, normalizedExcluded: ReadonlySet<string>): boolean {
  if (!normalizedExcluded.size) return false;
  const normalized = normalizeSandboxPath(path);
  if (normalizedExcluded.has("/") || normalizedExcluded.has(normalized)) return true;
  for (let slash = normalized.indexOf("/", 1); slash !== -1; slash = normalized.indexOf("/", slash + 1)) {
    if (normalizedExcluded.has(normalized.slice(0, slash))) return true;
  }
  return false;
}

function escapeFindPathPattern(path: string): string {
  return path.replace(/[\\*?[\]]/g, "\\$&");
}

function findPrunePatterns(startPath: string, normalizedExcluded: ReadonlySet<string>, recursive = false): string[] {
  if (!normalizedExcluded.size) return [];
  const startPrefix = startPath.length > 1 ? startPath.replace(/\/+$/, "") || "/" : startPath;
  const normalizedStart = normalizeSandboxPath(startPath);
  const patterns: string[] = [];
  for (const excludedPath of normalizedExcluded) {
    let relative: string | undefined;
    if (normalizedStart === "/") {
      if (excludedPath.startsWith("/") && excludedPath.length > 1) relative = excludedPath.slice(1);
    } else if (normalizedStart === ".") {
      if (!excludedPath.startsWith("/") && excludedPath !== "." && !excludedPath.startsWith("../")) {
        relative = excludedPath;
      }
    } else if (excludedPath.startsWith(`${normalizedStart}/`)) {
      relative = excludedPath.slice(normalizedStart.length + 1);
    }
    if (relative) {
      if (relative.includes("/") && (!recursive || isExcludedSandboxPath(posix.dirname(excludedPath), normalizedExcluded))) continue;
      const target = startPrefix === "/" ? `/${relative}` : `${startPrefix}/${relative}`;
      patterns.push(escapeFindPathPattern(target));
    }
  }
  return patterns;
}

function parseCommandFileEntry(entry: string, contextPath: string): SandboxFileEntry {
  const kindSeparator = entry.indexOf("\t");
  const sizeSeparator = entry.indexOf("\t", kindSeparator + 1);
  const kind = entry.slice(0, kindSeparator);
  const size = entry.slice(kindSeparator + 1, sizeSeparator);
  const path = entry.slice(sizeSeparator + 1);
  if (kindSeparator < 1 || sizeSeparator < 0 || !path)
    throw sandboxErrorDiagnostics.SANDBOX_R0107({ message: `[vitehub] Sandbox returned an invalid file entry for ${contextPath}.` });
  return {
    path,
    size: kind === "f" ? Number(size) : undefined,
    type: kind === "d" ? "directory" : kind === "l" ? "symlink" : "file",
  };
}

export async function statCommandFile(
  run: RuntimeSession["run"],
  options: { abortSignal?: AbortSignal; path: string },
  failure: (result: CommandResult) => Error,
): Promise<SandboxFileEntry | null> {
  options.abortSignal?.throwIfAborted();
  const findPath = !options.path || options.path.startsWith("/") || options.path.startsWith("./") || options.path.startsWith("../") || options.path === "." || options.path === ".."
    ? options.path
    : `./${options.path}`;
  const quoted = shellQuote(findPath);
  const result = await run({
    abortSignal: options.abortSignal,
    command: `if test -e ${quoted} || test -L ${quoted}; then find -P ${quoted} -maxdepth 0 -printf '%y\\t%s\\t%p\\0'; else exit 3; fi`,
  });
  if (result.exitCode === 3) return null;
  if (result.exitCode !== 0) throw failure(result);
  const [entry] = result.stdout.split("\0").filter(Boolean);
  if (!entry) return null;
  const parsed = parseCommandFileEntry(entry, options.path);
  return findPath === options.path ? parsed : { ...parsed, path: options.path };
}

export async function listCommandFiles(
  run: RuntimeSession["run"],
  options: { abortSignal?: AbortSignal; exclude?: readonly string[]; path: string; recursive?: boolean },
  failure: (result: CommandResult) => Error,
): Promise<SandboxFileEntry[]> {
  options.abortSignal?.throwIfAborted();
  const excluded = normalizeExcludedSandboxPaths(options.exclude);
  if (isExcludedSandboxPath(options.path, excluded)) return [];
  const prunePatterns = findPrunePatterns(options.path, excluded, options.recursive);
  const depth = options.recursive ? "-mindepth 1" : "-mindepth 1 -maxdepth 1";
  const prune = prunePatterns.length
    ? `\\( ${prunePatterns.map(pattern => `-path ${shellQuote(pattern)}`).join(" -o ")} \\) -prune -o `
    : "";
  const result = await run({
    abortSignal: options.abortSignal,
    command: `find -H ${shellQuote(options.path)} ${depth} ${prune}-printf '%y\\t%s\\t%p\\0'`,
  });
  if (result.exitCode !== 0) throw failure(result);
  return result.stdout.split("\0").filter(Boolean)
    .map(entry => parseCommandFileEntry(entry, options.path))
    .sort((left, right) => left.path.localeCompare(right.path));
}
