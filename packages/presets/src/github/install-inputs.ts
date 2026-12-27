import { createHash } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { glob, lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { mapWithLimit } from "@vite-hub/internal/concurrency";
import { parse, parseAllDocuments } from "yaml";
import { parseSyml } from "@yarnpkg/parsers";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";

const inputNames = new Set([".npmrc", ".yarnrc.yml", "package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock"]);
const dependencyFields = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "resolutions", "overrides", "catalog", "catalogs", "patchedDependencies"]);
const sourceFields = new Set(["resolved", "tarball", "resolution", "version", "specifier", "repo"]);
const downloadHosts = new Set(["registry.npmjs.org", "registry.yarnpkg.com", "pkg.pr.new", "github.com", "codeload.github.com"]);
const allowedProtocols = new Set(["npm", "workspace", "catalog", "file", "link", "portal", "https"]);
const localPathFields = new Set(["resolved", "tarball", "directory", "workspaces"]);
const descriptorKeyFields = new Set(["yarn.lock", "packages", "snapshots"]);
const localPathPrefix = /^(?:\.{1,2}[/\\]|[/\\]|~(?:[^/\\]*[/\\]|$)|[a-z]:[/\\])/i;
const localProtocolPattern = /(?:^|@)(file|link|portal):(.+)/i;
const gitHostLocalPattern = /^git(?:\+file)?:/i;
const gitProtocolPattern = /^git:\/\//i;
const descriptorLocalPattern = /(?:^|@)(?:file|link|portal):/i;
const descriptorProtocolPattern = /(?:^|@)[a-z][a-z\d+.-]*:/i;
const npmLinkProtocolPattern = /^[a-z][a-z\d+.-]*:/i;

function unwrapYarnVirtualSource(value: string): string {
  return value.includes("virtual:") ? value.replace(/(^|@)(?:virtual:[^#]*#)+/g, "$1") : value;
}

function checkDownloadSource(value: string): void {
  const decoded = unwrapYarnVirtualSource(value.includes("%") ? decodeURIComponent(value) : value);
  const hasColon = decoded.includes(":");
  if (hasColon) {
    if (decoded.includes("\\") && /(?:^|[@:(])https:/i.test(decoded)
      || /(?:^|[@:(])https:(?!\/\/)/i.test(decoded)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_URL_INVALID();
    for (const match of decoded.matchAll(/(?:^|[@:(])([a-z][a-z\d+.-]*):/gi)) {
      if (!allowedProtocols.has(match[1]!.toLowerCase())) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PROTOCOL_UNSUPPORTED();
    }
  }
  const source = hasColon && decoded.includes("://") ? decoded.match(/(?:^|[@:(])([a-z][a-z\d+.-]*:\/\/.+)/i)?.[1] : undefined;
  if (!source && decoded.includes("/")) {
    const last = decoded.charCodeAt(decoded.length - 1);
    const endsWithWordOrHash = decoded.includes("#")
      || (last >= 48 && last <= 57) || (last >= 65 && last <= 90) || (last >= 97 && last <= 122) || last === 95 || last === 46 || last === 45;
    if (endsWithWordOrHash && !/(?:^|@)npm:/.test(decoded) && /(?:^|@)(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}(?:#|$))[\w.-]+(?:#.*)?$/.test(decoded)) {
      throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_GIT_UNSUPPORTED();
    }
  }
  if (source && !/^file:/i.test(source)) {
    const url = new URL(source.replace(/^git\+/i, ""));
    if (url.protocol !== "https:" || !downloadHosts.has(url.hostname) || url.port || url.username || url.password) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_HOST_UNTRUSTED();
    const githubArchive = /^\/[^/]+\/[^/]+\/archive\/.+\.(?:tar\.gz|zip)$/i.test(url.pathname)
      || /^\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/.+\.(?:tgz|tar\.gz)$/i.test(url.pathname);
    if (/\.git\/?$/i.test(url.pathname) || url.hostname === "github.com" && !githubArchive) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_GIT_UNSUPPORTED();
  } else if (decoded.includes("@") && /(?:^|@)git@/i.test(decoded)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_HOST_UNTRUSTED();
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

type PendingIoSpec =
  | { kind: "path"; value: string; base: readonly string[] | null; workspace: boolean }
  | { kind: "local"; value: string; base: readonly string[] | null; copyContents: boolean }
  | { kind: "patch"; value: string; base: readonly string[] | null }
  | { kind: "invalid-yarn-patch"; value: string; base: readonly string[] | null };

type ResolvedIoEffect =
  | { kind: "none" }
  | { kind: "local-dir"; canonical: string; copyContents: boolean }
  | { kind: "file"; path: string };

export interface InstallLockfile {
  parsed?: { sourceHash: string; withoutHook?: string };
}

interface CachedPnpmLockfile {
  readonly effects: readonly PendingIoSpec[];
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
  const canonicalCache = new Map<string, Promise<string>>();
  const statCache = new Map<string, Promise<Stats | undefined>>();
  const cachedRealpath = (path: string): Promise<string> => {
    let pending = canonicalCache.get(path);
    if (!pending) {
      pending = realpath(path);
      canonicalCache.set(path, pending);
    }
    return pending;
  };
  const cachedStat = (path: string): Promise<Stats | undefined> => {
    let pending = statCache.get(path);
    if (!pending) {
      pending = stat(path).catch(() => undefined);
      statCache.set(path, pending);
    }
    return pending;
  };
  async function checkPath(value: string, base: string, workspace = false) {
    let decoded = decodeURIComponent(workspace ? value.replace(/^!+/, "") : value);
    if (decoded.startsWith("//") || /^[a-z]:/i.test(decoded) || decoded.includes("\\") || decoded.startsWith("~")) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATH_HOST_LOCAL();
    if (!inside(resolve(base, decoded))) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATH_OUTSIDE();
    if (/[*?{[]/.test(decoded)) {
      const parts = decoded.split("/");
      for (let length = 1; length <= parts.length; length++) {
        const pattern = parts.slice(0, length).join("/");
        if (!/[*?{[]/.test(pattern)) continue;
        for await (const match of glob(pattern, { cwd: base })) {
          if (!inside(await cachedRealpath(resolve(base, match)))) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_SYMLINK_OUTSIDE();
        }
      }
      decoded = decoded.split(/[*?{[]/, 1)[0]!;
    }
    const path = resolve(base, decoded || ".");
    if (!inside(path)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATH_OUTSIDE();
    let current = path;
    for (;;) {
      try {
        const canonical = await cachedRealpath(current);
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
  async function resolveLocalPackage(value: string, base: string, copyContents = true): Promise<ResolvedIoEffect> {
    await checkPath(value, base);
    const path = resolve(base, value.includes("%") ? decodeURIComponent(value) : value);
    const info = await cachedStat(path);
    if (info?.isDirectory()) {
      const canonical = await cachedRealpath(path);
      return { kind: "local-dir", canonical, copyContents };
    }
    if (info?.isFile()) return { kind: "file", path };
    return { kind: "none" };
  }
  async function resolvePatch(value: string, base: string): Promise<ResolvedIoEffect> {
    await checkPath(value, base);
    const path = resolve(base, value.includes("%") ? decodeURIComponent(value) : value);
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCH_MISSING({ path: relative(root, path) });
      throw error;
    });
    if (!info.isFile()) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCH_NOT_FILE();
    return { kind: "file", path };
  }
  const ioConcurrency = 32;
  async function executeIoSpecs(specs: readonly PendingIoSpec[], directory: string, discoveredRoots: string[]): Promise<void> {
    if (!specs.length) return;
    const effects = await mapWithLimit(specs, ioConcurrency, async (spec): Promise<ResolvedIoEffect> => {
      const base = spec.base ? resolveEffectBase(directory, spec.base) : root;
      if (spec.kind === "path") {
        await checkPath(spec.value, base, spec.workspace);
        return { kind: "none" };
      }
      if (spec.kind === "local") return await resolveLocalPackage(spec.value, base, spec.copyContents);
      if (spec.kind === "patch") return await resolvePatch(spec.value, base);
      await checkPath(spec.value, base);
      throw presetsErrorDiagnostics.PRESETS_YARN_PATCH_SELECTOR_INVALID();
    });
    for (const effect of effects) {
      if (effect.kind === "local-dir") {
        discoveredRoots.push(effect.canonical);
        if (effect.copyContents) dependencyDirectories.add(effect.canonical);
        else linkedDirectories.add(effect.canonical);
      } else if (effect.kind === "file") {
        dependencyFiles.add(effect.path);
      }
    }
  }
  function collectEffects(data: unknown, name: string, pendingIo: PendingIoSpec[]) {
    function inspectYarnPatch(value: string, base: readonly string[]): boolean {
      if (!value.includes(":")) return false;
      const patch = value.match(/(?:^|@)patch:([^#]+)#(.+?)(?:::.*)?$/i);
      if (!patch) return false;
      inspect(decodeURIComponent(patch[1]!), base, true);
      for (const source of patch[2]!.split("&")) {
        const path = decodeURIComponent(source).replace(/^optional!/, "");
        if (/^~?builtin<compat\/[a-z\d._/-]+>$/i.test(path)) continue;
        if (!path.startsWith("~/")) {
          pendingIo.push({ kind: "invalid-yarn-patch", value: encodeURIComponent(path), base });
          continue;
        }
        pendingIo.push({ kind: "patch", value: encodeURIComponent(path.slice(2)), base: null });
      }
      return true;
    }
    function inspectPnpmPatches(value: unknown, base: readonly string[], isLockfile: boolean): void {
      if (!isRuntimeRecord(value)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCHES_INVALID();
      for (const entry of Object.values(value)) {
        if (isLockfile && hasRuntimeType(entry, "string") && /^[a-f\d]{64}$/.test(entry)) continue;
        const path = hasRuntimeType(entry, "string") ? entry : isRuntimeRecord(entry) ? entry.path : undefined;
        if (!hasRuntimeType(path, "string")) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCH_PATH_INVALID();
        pendingIo.push({ kind: "patch", value: path, base });
      }
    }
    function inspect(value: unknown, base: readonly string[], dependency = false, field = "", npmPackageEntry = false): void {
      if (typeof value === "string") {
        const hasColon = value.includes(":");
        const isSource = dependency || sourceFields.has(field);
        if (!hasColon) {
          if (field === "workspaces") { pendingIo.push({ kind: "path", value, base, workspace: true }); return; }
          if (!isSource) {
            if (field === "directory") pendingIo.push({ kind: "local", value, base, copyContents: true });
            return;
          }
          if (value.includes("%") || value.includes("/") || value.includes("@")) checkDownloadSource(value);
          if (dependency || localPathFields.has(field)) {
            const first = value.charCodeAt(0);
            if ((first === 46 || first === 47 || first === 92 || first === 126) && localPathPrefix.test(value)) {
              pendingIo.push({ kind: "local", value, base, copyContents: true });
            } else if (field === "directory") {
              pendingIo.push({ kind: "local", value, base, copyContents: true });
            }
          }
          return;
        }
        const source = unwrapYarnVirtualSource(value);
        if (source !== value) { inspect(source, base, dependency, field); return; }
        if (field === "workspaces") { pendingIo.push({ kind: "path", value, base, workspace: true }); return; }
        if (isSource && inspectYarnPatch(value, base)) return;
        if (isSource) checkDownloadSource(value);
        if (gitHostLocalPattern.test(value) && !gitProtocolPattern.test(value)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_GIT_HOST_LOCAL();
        const local = value.match(localProtocolPattern);
        if (local) {
          pendingIo.push({ kind: "local", value: local[2]!, base, copyContents: local[1]!.toLowerCase() === "file" });
        } else if ((dependency || localPathFields.has(field)) && localPathPrefix.test(value)) {
          pendingIo.push({ kind: "local", value, base, copyContents: true });
        } else if (field === "directory") {
          pendingIo.push({ kind: "local", value, base, copyContents: true });
        }
        return;
      }
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index++) inspect(value[index], base, dependency, field);
        return;
      }
      if (!isRuntimeRecord(value)) return;
      const npmLink = npmPackageEntry && value.link === true;
      if (npmLink) {
        if (!hasRuntimeType(value.resolved, "string") || npmLinkProtocolPattern.test(value.resolved.includes("%") ? decodeURIComponent(value.resolved) : value.resolved)) {
          throw presetsErrorDiagnostics.PRESETS_NPM_WORKSPACE_LINK_INVALID();
        }
        pendingIo.push({ kind: "local", value: value.resolved, base: null, copyContents: false });
      }
      const checkKeys = dependency || descriptorKeyFields.has(field);
      const isNpmPackagesContainer = npm && (field === "package-lock.json" || field === "npm-shrinkwrap.json");
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        if (npmLink && key === "resolved") continue;
        if (key === "workspaces" && pnpm) continue;
        const entry = value[key];
        if (key === "patchedDependencies") {
          inspectPnpmPatches(entry, base, field === "pnpm-lock.yaml");
        } else if (isNpmPackagesContainer && key === "packages" && isRuntimeRecord(entry)) {
          for (const location in entry) {
            if (Object.hasOwn(entry, location)) inspect(entry[location], base, false, location, true);
          }
        } else if (key === "importers" && isRuntimeRecord(entry)) {
          for (const importer in entry) {
            if (!Object.hasOwn(entry, importer)) continue;
            pendingIo.push({ kind: "path", value: importer, base, workspace: false });
            inspect(entry[importer], [...base, importer]);
          }
        } else {
          if (checkKeys && (key.includes(":") || key.includes("%"))) {
            const descriptors = key.includes(",") ? key.split(/,\s+/) : [key];
            for (const descriptor of descriptors) {
              if (descriptor.includes(":") && descriptorLocalPattern.test(descriptor)) inspect(descriptor, base, true);
              const decodedDescriptor = descriptor.includes("%") ? decodeURIComponent(descriptor) : descriptor;
              if (decodedDescriptor.includes(":") && descriptorProtocolPattern.test(decodedDescriptor) && !inspectYarnPatch(descriptor, base)) {
                checkDownloadSource(descriptor);
              }
            }
          }
          inspect(entry, base, dependency || dependencyFields.has(key), key === "packages" && field === "workspaces" ? "workspaces" : key);
        }
      }
    }
    inspect(data, [], false, name);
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
      const canonicals = await mapWithLimit(matchedPaths, visitConcurrency, async (match) => {
        const path = resolve(directory, match);
        const [canonical, isDir] = await Promise.all([
          cachedRealpath(path),
          cachedStat(path).then(info => info?.isDirectory()),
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
          await executeIoSpecs(cached.effects, directory, discoveredRoots);
          if (rootLockfile && !rootLockfile.parsed) rootLockfile.parsed = { sourceHash, withoutHook: cached.withoutHook };
          continue;
        }
        const documents = parseAllDocuments(source);
        const effects: PendingIoSpec[] = [];
        for (const document of documents) {
          if (document.errors.length) throw document.errors[0];
          const value: unknown = document.toJS();
          collectEffects(value, entry.name, effects);
        }
        await executeIoSpecs(effects, directory, discoveredRoots);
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
      const effects: PendingIoSpec[] = [];
      collectEffects(data, entry.name, effects);
      await executeIoSpecs(effects, directory, discoveredRoots);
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
    const waveResults = await mapWithLimit(wave, visitConcurrency, visitDirectory);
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
