import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { glob, lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse, parseAllDocuments } from "yaml";
import { parseSyml } from "@yarnpkg/parsers";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";

const inputNames = new Set([".npmrc", ".yarnrc.yml", "package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock"]);
const dependencyFields = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "resolutions", "overrides", "catalog", "catalogs", "patchedDependencies"]);
const sourceFields = new Set(["resolved", "tarball", "resolution", "version", "specifier", "repo"]);
const downloadHosts = new Set(["registry.npmjs.org", "registry.yarnpkg.com", "pkg.pr.new", "github.com", "codeload.github.com"]);

function unwrapYarnVirtualSource(value: string): string {
  return value.replace(/(^|@)(?:virtual:[^#]*#)+/g, "$1");
}

function checkDownloadSource(value: string): void {
  const decoded = unwrapYarnVirtualSource(decodeURIComponent(value));
  if (decoded.includes("\\") && /(?:^|[@:(])https:/i.test(decoded)
    || /(?:^|[@:(])https:(?!\/\/)/i.test(decoded)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_URL_INVALID();
  for (const match of decoded.matchAll(/(?:^|[@:(])([a-z][a-z\d+.-]*):/gi)) {
    if (!["npm", "workspace", "catalog", "file", "link", "portal", "https"].includes(match[1]!.toLowerCase())) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PROTOCOL_UNSUPPORTED();
  }
  const source = decoded.match(/(?:^|[@:(])([a-z][a-z\d+.-]*:\/\/.+)/i)?.[1];
  if (!source && !/(?:^|@)npm:/.test(decoded) && /(?:^|@)(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}(?:#|$))[\w.-]+(?:#.*)?$/.test(decoded)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_GIT_UNSUPPORTED();
  if (source && !/^file:/i.test(source)) {
    const url = new URL(source.replace(/^git\+/i, ""));
    if (url.protocol !== "https:" || !downloadHosts.has(url.hostname) || url.port || url.username || url.password) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_HOST_UNTRUSTED();
    const githubArchive = /^\/[^/]+\/[^/]+\/archive\/.+\.(?:tar\.gz|zip)$/i.test(url.pathname)
      || /^\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/.+\.(?:tgz|tar\.gz)$/i.test(url.pathname);
    if (/\.git\/?$/i.test(url.pathname) || url.hostname === "github.com" && !githubArchive) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_GIT_UNSUPPORTED();
  } else if (/(?:^|@)git@/i.test(decoded)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_HOST_UNTRUSTED();
}
const booleanSettings = new Set(["auto-install-peers", "strict-peer-dependencies", "hoist", "shamefully-hoist", "link-workspace-packages", "prefer-workspace-packages", "shared-workspace-lockfile", "package-manager-strict", "legacy-peer-deps", "install-links", "block-exotic-subdeps"]);
const patternSettings = new Set(["hoist-pattern", "public-hoist-pattern", "trust-policy-exclude"]);
const workspaceFields = new Set(["packages", "catalog", "catalogs", "catalogMode", "overrides", "peerDependencyRules", "minimumReleaseAge", "minimumReleaseAgeExclude", "packageExtensions", "patchedDependencies", "onlyBuiltDependencies", "ignoredBuiltDependencies", "neverBuiltDependencies", "allowBuilds", "supportedArchitectures"]);

function supportedSetting(key: string, value: unknown): boolean {
  const normalized = key.replace(/\[\]$/, "").replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
  if (normalized === "link-workspace-packages" && value === "deep") return true;
  if (booleanSettings.has(normalized)) return value === true || value === false || value === "true" || value === "false";
  if (normalized === "node-linker") return value === "isolated" || value === "hoisted" || value === "pnp";
  if (normalized === "trust-policy") return value === "no-downgrade" || value === "off";
  if (normalized === "trust-policy-ignore-after") return /^\d+$/.test(String(value));
  if (patternSettings.has(normalized)) return Array.isArray(value)
    ? value.every(item => hasRuntimeType(item, "string")) : hasRuntimeType(value, "string");
  return false;
}

function validateNpmConfig(source: string): void {
  for (const line of source.split(/\r?\n/)) {
    const setting = line.trim();
    if (!setting || /^[;#]/.test(setting)) continue;
    const separator = setting.indexOf("=");
    const key = setting.slice(0, separator).trim();
    const value = setting.slice(separator + 1).trim();
    if (separator < 1 || !supportedSetting(key, value)) throw presetsErrorDiagnostics.PRESETS_NPM_CONFIG_UNSUPPORTED({ key: key || setting });
  }
}

/** Whether `error` is a dependency file with merge conflict markers: `PRESETS_GITHUB_DEPENDENCY_CONFLICT`. */
export function isGitHubDependencyConflictError(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, "code") === "PRESETS_GITHUB_DEPENDENCY_CONFLICT";
}

/**
 * Validate decoded manifests and lockfiles before a package manager can read host paths.
 * `inputs` receives a SHA-256 of each input file by checkout path.
 */
export async function validateGitHubInstallInputs(target: string, prepareLinkedBins?: (paths: readonly string[]) => Promise<void>, inputs?: Record<string, string>): Promise<string> {
  return await validateWorkspaceInputs(target, prepareLinkedBins, inputs);
}

export interface InstallLockfile {
  parsed?: { sourceHash: string; withoutHook?: string };
}

type LockfileFsEffect =
  | { readonly kind: "checkPath"; readonly value: string; readonly base: readonly string[]; readonly workspace?: boolean }
  | { readonly kind: "localPackage"; readonly value: string; readonly base: readonly string[]; readonly copyContents: boolean }
  | { readonly kind: "patch"; readonly value: string; readonly base: readonly string[]; readonly fromRoot?: boolean };

interface CachedPnpmLockfile {
  readonly effects: readonly LockfileFsEffect[];
  readonly withoutHook?: string;
}

const maxPnpmLockfileCacheEntries = 16;
const pnpmLockfileCache = new Map<string, CachedPnpmLockfile>();
const inlineReadLimitBytes = 256 * 1024;
const visitConcurrency = 16;

function readCachedPnpmLockfile(key: string): CachedPnpmLockfile | undefined {
  const cached = pnpmLockfileCache.get(key);
  if (!cached) return undefined;
  pnpmLockfileCache.delete(key);
  pnpmLockfileCache.set(key, cached);
  return cached;
}

function storeCachedPnpmLockfile(key: string, value: CachedPnpmLockfile): void {
  if (pnpmLockfileCache.has(key)) pnpmLockfileCache.delete(key);
  else if (pnpmLockfileCache.size >= maxPnpmLockfileCacheEntries) pnpmLockfileCache.delete(pnpmLockfileCache.keys().next().value!);
  pnpmLockfileCache.set(key, value);
}

async function mapConcurrent<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length <= 1) return items.length === 1 ? [await worker(items[0]!)] : [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runWorker = async () => {
    for (;;) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runWorker));
  return results;
}

function resolveEffectBase(directory: string, segments: readonly string[]): string {
  let current = directory;
  for (const segment of segments) current = resolve(current, segment);
  return current;
}

export async function validateWorkspaceInputs(target: string, prepareLinkedBins?: (paths: readonly string[]) => Promise<void>, inputs?: Record<string, string>, lockfile?: InstallLockfile): Promise<string> {
  const hash = createHash("sha256");
  const root = await realpath(target);
  const inside = (path: string) => { const part = relative(root, path); return part !== ".." && !part.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(part); };
  const pnpm = await stat(join(root, "pnpm-lock.yaml")).then(info => info.isFile(), () => false);
  const npm = !pnpm && (await stat(join(root, "package-lock.json")).then(info => info.isFile(), () => false)
    || await stat(join(root, "npm-shrinkwrap.json")).then(info => info.isFile(), () => false));
  const dependencyFiles = new Set<string>();
  const dependencyDirectories = new Set<string>();
  const linkedDirectories = new Set<string>();
  const linkedBinFiles = new Set<string>();
  async function checkPath(value: string, base: string, workspace = false) {
    let decoded = decodeURIComponent(workspace ? value.replace(/^!+/, "") : value);
    if (decoded.startsWith("//") || /^[a-z]:/i.test(decoded) || decoded.includes("\\") || decoded.startsWith("~")) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATH_HOST_LOCAL();
    if (!inside(resolve(base, decoded))) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATH_OUTSIDE();
    const parts = decoded.split("/");
    for (let length = 1; length <= parts.length; length++) {
      const pattern = parts.slice(0, length).join("/");
      if (!/[*?{[]/.test(pattern)) continue;
      for await (const match of glob(pattern, { cwd: base })) {
        if (!inside(await realpath(resolve(base, match)))) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_SYMLINK_OUTSIDE();
      }
    }
    decoded = decoded.split(/[*?{[]/, 1)[0]!;
    const path = resolve(base, decoded || ".");
    if (!inside(path)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATH_OUTSIDE();
    let current = path;
    for (;;) {
      try {
        const canonical = await realpath(current);
        if (!inside(canonical)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_SYMLINK_OUTSIDE();
        return canonical;
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        const parent = dirname(current);
        if (parent === current) throw error;
        current = parent;
      }
    }
  }
  async function selectLocalPackage(value: string, base: string, discoveredRoots: string[], copyContents = true) {
    await checkPath(value, base);
    const path = resolve(base, decodeURIComponent(value));
    const info = await stat(path).catch(() => undefined);
    if (info?.isDirectory()) {
      const canonical = await realpath(path);
      discoveredRoots.push(canonical);
      if (copyContents) dependencyDirectories.add(canonical);
      else linkedDirectories.add(canonical);
    }
    else if (info?.isFile()) dependencyFiles.add(path);
  }
  async function selectPatch(value: string, base: string) {
    await checkPath(value, base);
    const path = resolve(base, decodeURIComponent(value));
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCH_MISSING({ path: relative(root, path) });
      throw error;
    });
    if (!info.isFile()) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCH_NOT_FILE();
    dependencyFiles.add(path);
  }
  async function replayLockfileEffects(effects: readonly LockfileFsEffect[], directory: string, discoveredRoots: string[]) {
    for (const effect of effects) {
      if (effect.kind === "checkPath") {
        await checkPath(effect.value, resolveEffectBase(directory, effect.base), effect.workspace);
      } else if (effect.kind === "localPackage") {
        await selectLocalPackage(effect.value, resolveEffectBase(directory, effect.base), discoveredRoots, effect.copyContents);
      } else {
        await selectPatch(effect.value, effect.fromRoot ? root : resolveEffectBase(directory, effect.base));
      }
    }
  }
  async function inspectYarnPatch(value: string, base: string, discoveredRoots: string[], baseSegments: readonly string[], effects?: LockfileFsEffect[]): Promise<boolean> {
    const patch = value.match(/(?:^|@)patch:([^#]+)#(.+?)(?:::.*)?$/i);
    if (!patch) return false;
    await inspect(decodeURIComponent(patch[1]!), base, discoveredRoots, true, "", false, baseSegments, effects);
    for (const source of patch[2]!.split("&")) {
      const path = decodeURIComponent(source).replace(/^optional!/, "");
      if (/^~?builtin<compat\/[a-z\d._/-]+>$/i.test(path)) continue;
      if (!path.startsWith("~/")) {
        await checkPath(encodeURIComponent(path), base);
        throw presetsErrorDiagnostics.PRESETS_YARN_PATCH_SELECTOR_INVALID();
      }
      const patchValue = encodeURIComponent(path.slice(2));
      effects?.push({ kind: "patch", value: patchValue, base: baseSegments, fromRoot: true });
      await selectPatch(patchValue, root);
    }
    return true;
  }
  async function inspectPnpmPatches(value: unknown, base: string, isLockfile: boolean, baseSegments: readonly string[], effects?: LockfileFsEffect[]) {
    if (!isRuntimeRecord(value)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCHES_INVALID();
    for (const entry of Object.values(value)) {
      if (isLockfile && hasRuntimeType(entry, "string") && /^[a-f\d]{64}$/.test(entry)) continue;
      const path = hasRuntimeType(entry, "string") ? entry : isRuntimeRecord(entry) ? entry.path : undefined;
      if (!hasRuntimeType(path, "string")) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCH_PATH_INVALID();
      effects?.push({ kind: "patch", value: path, base: baseSegments });
      await selectPatch(path, base);
    }
  }
  async function inspect(value: unknown, base: string, discoveredRoots: string[], dependency = false, field = "", npmPackageEntry = false, baseSegments: readonly string[] = [], effects?: LockfileFsEffect[]): Promise<void> {
    if (hasRuntimeType(value, "string")) {
      const source = unwrapYarnVirtualSource(value);
      if (source !== value) return await inspect(source, base, discoveredRoots, dependency, field, false, baseSegments, effects);
      if (field === "workspaces") {
        effects?.push({ kind: "checkPath", value, base: baseSegments, workspace: true });
        await checkPath(value, base, true);
        return;
      }
      if ((dependency || sourceFields.has(field)) && await inspectYarnPatch(value, base, discoveredRoots, baseSegments, effects)) return;
      if (dependency || sourceFields.has(field)) checkDownloadSource(value);
      if (/^git(?:\+file)?:/i.test(value) && !/^git:\/\//i.test(value)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_GIT_HOST_LOCAL();
      const local = value.match(/(?:^|@)(file|link|portal):(.+)/i);
      if (local) {
        const copyContents = local[1]!.toLowerCase() === "file";
        effects?.push({ kind: "localPackage", value: local[2]!, base: baseSegments, copyContents });
        await selectLocalPackage(local[2]!, base, discoveredRoots, copyContents);
      } else if ((dependency || ["resolved", "tarball", "directory", "workspaces"].includes(field)) && /^(?:\.{1,2}[/\\]|[/\\]|~(?:[^/\\]*[/\\]|$)|[a-z]:[/\\])/i.test(value)) {
        effects?.push({ kind: "localPackage", value, base: baseSegments, copyContents: true });
        await selectLocalPackage(value, base, discoveredRoots);
      } else if (field === "directory") {
        effects?.push({ kind: "localPackage", value, base: baseSegments, copyContents: true });
        await selectLocalPackage(value, base, discoveredRoots);
      }
      return;
    }
    if (Array.isArray(value)) { for (const entry of value) await inspect(entry, base, discoveredRoots, dependency, field, false, baseSegments, effects); return; }
    if (!isRuntimeRecord(value)) return;
    const npmLink = npmPackageEntry && value.link === true;
    if (npmLink) {
      if (!hasRuntimeType(value.resolved, "string") || /^[a-z][a-z\d+.-]*:/i.test(decodeURIComponent(value.resolved))) {
        throw presetsErrorDiagnostics.PRESETS_NPM_WORKSPACE_LINK_INVALID();
      }
      await selectLocalPackage(value.resolved, root, discoveredRoots, false);
    }
    for (const [key, entry] of Object.entries(value)) {
      if (npmLink && key === "resolved") continue;
      if (key === "workspaces" && pnpm) continue;
      if (key === "patchedDependencies") {
        await inspectPnpmPatches(entry, base, field === "pnpm-lock.yaml", baseSegments, effects);
      } else if (npm && ["package-lock.json", "npm-shrinkwrap.json"].includes(field) && key === "packages" && isRuntimeRecord(entry)) {
        for (const [location, contents] of Object.entries(entry)) await inspect(contents, base, discoveredRoots, false, location, true, baseSegments, effects);
      } else if (key === "importers" && isRuntimeRecord(entry)) {
        for (const [importer, contents] of Object.entries(entry)) {
          effects?.push({ kind: "checkPath", value: importer, base: baseSegments });
          await checkPath(importer, base);
          await inspect(contents, resolve(base, importer), discoveredRoots, false, "", false, [...baseSegments, importer], effects);
        }
      } else {
        if (dependency || ["yarn.lock", "packages", "snapshots"].includes(field)) {
          for (const descriptor of key.split(/,\s+/)) {
            if (/(?:^|@)(?:file|link|portal):/i.test(descriptor)) await inspect(descriptor, base, discoveredRoots, true, "", false, baseSegments, effects);
            if (/(?:^|@)[a-z][a-z\d+.-]*:/i.test(decodeURIComponent(descriptor)) && !(await inspectYarnPatch(descriptor, base, discoveredRoots, baseSegments, effects))) checkDownloadSource(descriptor);
          }
        }
        await inspect(entry, base, discoveredRoots, dependency || dependencyFields.has(key), key === "packages" && field === "workspaces" ? "workspaces" : key, false, baseSegments, effects);
      }
    }
  }
  async function selectWorkspaces(patterns: unknown, directory: string, discoveredRoots: string[]): Promise<void> {
    if (!Array.isArray(patterns)) return;
    const values = patterns.filter(value => hasRuntimeType(value, "string"));
    for (const value of values) await checkPath(value, directory, true);
    const exclude = ["**/node_modules/**", "**/.git/**", ...values.filter(value => value.startsWith("!")).map(value => value.replace(/^!+/, ""))];
    for (const pattern of values.filter(value => !value.startsWith("!"))) {
      const matchedPaths: string[] = [];
      for await (const match of glob(pattern, { cwd: directory, exclude })) matchedPaths.push(match);
      matchedPaths.sort();
      const canonicals = await mapConcurrent(matchedPaths, visitConcurrency, async (match) => {
        const path = resolve(directory, match);
        const [canonical, isDir] = await Promise.all([
          realpath(path),
          stat(path).then(info => info.isDirectory(), () => false),
        ]);
        if (!inside(canonical)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_SYMLINK_OUTSIDE();
        return isDir ? canonical : undefined;
      });
      for (const canonical of canonicals) if (canonical) discoveredRoots.push(canonical);
    }
  }
  async function visitDirectory(directory: string): Promise<{ files: Array<{ relPath: string; source: string; sourceHash?: string }>; discoveredRoots: string[] }> {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    const inputEntries: Array<{ name: string; path: string }> = [];
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      if (npm && entry.name === ".npmrc" && directory !== root) continue;
      if (entry.isSymbolicLink()) {
        if (inputNames.has(entry.name)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_INPUT_SYMLINK();
      } else if (!entry.isDirectory() && inputNames.has(entry.name)) {
        inputEntries.push({ name: entry.name, path: join(directory, entry.name) });
      }
    }
    const sources = await Promise.all(inputEntries.map(entry => readFile(entry.path, "utf8")));
    const files: Array<{ relPath: string; source: string; sourceHash?: string }> = [];
    const discoveredRoots: string[] = [];
    for (let index = 0; index < inputEntries.length; index++) {
      const entry = inputEntries[index]!;
      const source = sources[index]!;
      const relPath = relative(root, entry.path);
      if (/^<{7} /m.test(source)) throw presetsErrorDiagnostics.PRESETS_GITHUB_DEPENDENCY_CONFLICT({ file: relPath });
      if (entry.name === ".npmrc") {
        files.push({ relPath, source });
        validateNpmConfig(source);
        continue;
      }
      if (entry.name === ".yarnrc.yml") {
        files.push({ relPath, source });
        continue;
      }
      if (entry.name === "pnpm-lock.yaml") {
        const sourceHash = createHash("sha256").update(source).digest("hex");
        files.push({ relPath, source, sourceHash });
        const rootLockfile = directory === root ? lockfile : undefined;
        const cacheKey = `${sourceHash}:${pnpm ? "1" : "0"}`;
        const cached = readCachedPnpmLockfile(cacheKey);
        if (cached) {
          await replayLockfileEffects(cached.effects, directory, discoveredRoots);
          if (rootLockfile && !rootLockfile.parsed) rootLockfile.parsed = { sourceHash, withoutHook: cached.withoutHook };
          continue;
        }
        const documents = parseAllDocuments(source);
        const effects: LockfileFsEffect[] = [];
        for (const document of documents) {
          if (document.errors.length) throw document.errors[0];
          const value: unknown = document.toJS();
          await inspect(value, directory, discoveredRoots, false, entry.name, false, [], effects);
        }
        let withoutHook: string | undefined;
        let changed = false;
        for (const document of documents) if (document.delete("pnpmfileChecksum")) changed = true;
        if (changed) withoutHook = documents.map(String).join("");
        storeCachedPnpmLockfile(cacheKey, { effects, withoutHook });
        if (rootLockfile && !rootLockfile.parsed) rootLockfile.parsed = { sourceHash, withoutHook };
        continue;
      }
      files.push({ relPath, source });
      let data: unknown;
      if (entry.name === "yarn.lock") {
        data = parseSyml(/^__metadata:/m.test(source) ? source : `# yarn lockfile v1\n${source}`);
        if (!isRuntimeRecord(data) || Object.values(data).some(value => !isRuntimeRecord(value))) throw presetsErrorDiagnostics.PRESETS_YARN_LOCKFILE_INVALID();
      } else data = entry.name.endsWith(".json") ? JSON.parse(source) : parse(source);
      await inspect(data, directory, discoveredRoots, false, entry.name);
      if (entry.name === "package.json" && !pnpm && isRuntimeRecord(data)) {
        await selectWorkspaces(Array.isArray(data.workspaces) ? data.workspaces : isRuntimeRecord(data.workspaces) ? data.workspaces.packages : undefined, directory, discoveredRoots);
      }
      if (entry.name === "pnpm-workspace.yaml" && isRuntimeRecord(data)) {
        for (const [key, value] of Object.entries(data)) {
          if (!workspaceFields.has(key) && !supportedSetting(key, value)) throw presetsErrorDiagnostics.PRESETS_PNPM_CONFIG_UNSUPPORTED({ key });
        }
        if (pnpm) await selectWorkspaces(data.packages ?? ["**"], directory, discoveredRoots);
      }
    }
    return { files, discoveredRoots };
  }
  const visitedRoots = new Set([root]);
  let wave = [root];
  while (wave.length) {
    const waveResults = await mapConcurrent(wave, visitConcurrency, visitDirectory);
    const nextWave: string[] = [];
    for (const result of waveResults) {
      for (const file of result.files) {
        hash.update(file.relPath).update("\0").update(file.source).update("\0");
        if (inputs) inputs[file.relPath] = file.sourceHash ?? createHash("sha256").update(file.source).digest("hex");
      }
      for (const dir of result.discoveredRoots) {
        if (!visitedRoots.has(dir)) {
          visitedRoots.add(dir);
          nextWave.push(dir);
        }
      }
    }
    wave = nextWave;
  }
  for (const directory of linkedDirectories) {
    const source = await readFile(join(directory, "package.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (source === undefined) continue;
    const manifest: unknown = JSON.parse(source);
    if (!isRuntimeRecord(manifest) || manifest.bin === undefined) continue;
    const targets = hasRuntimeType(manifest.bin, "string") ? [manifest.bin]
      : isRuntimeRecord(manifest.bin) ? Object.values(manifest.bin) : undefined;
    if (!targets) throw presetsErrorDiagnostics.PRESETS_LINKED_BIN_INVALID();
    for (const target of targets) {
      if (!hasRuntimeType(target, "string") || !target) throw presetsErrorDiagnostics.PRESETS_LINKED_BIN_INVALID();
      const canonical = await checkPath(encodeURIComponent(target), directory);
      const path = resolve(directory, target);
      if ([path, canonical].some(candidate => relative(root, candidate).split(/[\\/]/).includes(".git"))) throw presetsErrorDiagnostics.PRESETS_LINKED_BIN_GIT_METADATA();
      linkedBinFiles.add(path);
    }
  }
  await prepareLinkedBins?.([...linkedBinFiles].map(path => relative(root, path)));
  const fingerprintedDirectories = new Set<string>();
  async function collectDependencyFiles(directory: string): Promise<void> {
    if (fingerprintedDirectories.has(directory)) return;
    fingerprintedDirectories.add(directory);
    const subdirs: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) subdirs.push(path);
      else if (entry.isFile()) dependencyFiles.add(path);
      else throw presetsErrorDiagnostics.PRESETS_LOCAL_DEPENDENCY_CONTENTS_INVALID();
    }
    if (subdirs.length) await Promise.all(subdirs.map(collectDependencyFiles));
  }
  await Promise.all([...dependencyDirectories].map(collectDependencyFiles));
  const sortedFiles = [...new Set([...dependencyFiles, ...linkedBinFiles])].sort();
  for (let start = 0; start < sortedFiles.length; start += visitConcurrency) {
    const batch = sortedFiles.slice(start, start + visitConcurrency);
    const inspected = await Promise.all(batch.map(async (path) => {
      const isLinkedBin = linkedBinFiles.has(path);
      const info = isLinkedBin ? await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      }) : await stat(path);
      if (!info) return { path, missing: true as const };
      if (isLinkedBin && !info.isFile()) throw presetsErrorDiagnostics.PRESETS_LINKED_BIN_NOT_FILE();
      const modeTag = info.mode & 0o111 ? "executable\0" : "regular\0";
      if (info.size <= inlineReadLimitBytes) {
        const buffer = await readFile(path);
        const fileHash = inputs ? createHash("sha256").update(modeTag).update(buffer).digest("hex") : undefined;
        return { path, missing: false as const, modeTag, buffer, fileHash };
      }
      return { path, missing: false as const, modeTag, buffer: undefined, fileHash: undefined };
    }));
    for (const entry of inspected) {
      const relPath = relative(root, entry.path);
      hash.update(relPath).update("\0");
      if (entry.missing) {
        hash.update("missing-bin\0");
        if (inputs) inputs[relPath] = "missing";
        continue;
      }
      hash.update(entry.modeTag);
      if (entry.buffer !== undefined) {
        hash.update(entry.buffer);
        hash.update("\0");
        if (inputs && entry.fileHash !== undefined) inputs[relPath] = entry.fileHash;
        continue;
      }
      const file = inputs ? createHash("sha256").update(entry.modeTag) : undefined;
      for await (const chunk of createReadStream(entry.path)) {
        hash.update(chunk);
        file?.update(chunk);
      }
      hash.update("\0");
      if (inputs && file) inputs[relPath] = file.digest("hex");
    }
  }
  return hash.digest("hex");
}
