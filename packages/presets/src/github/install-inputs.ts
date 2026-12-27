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
  | { kind: "path"; value: string; baseRel: string; workspace: boolean }
  | { kind: "local"; value: string; baseRel: string; copyContents: boolean }
  | { kind: "patch"; value: string; baseRel: string }
  | { kind: "invalid-yarn-patch"; value: string; baseRel: string };

type ResolvedIoEffect =
  | { kind: "none" }
  | { kind: "local-dir"; canonical: string; copyContents: boolean }
  | { kind: "file"; path: string };

export interface InstallLockfile {
  parsed?: { source: string; values: unknown[]; withoutHook?: string; ioSpecs?: PendingIoSpec[] };
}

export async function validateWorkspaceInputs(target: string, prepareLinkedBins?: (paths: readonly string[]) => Promise<void>, inputs?: Record<string, string>, lockfile?: InstallLockfile): Promise<string> {
  const hash = createHash("sha256");
  const root = await realpath(target);
  const inside = (path: string) => { const part = relative(root, path); return part !== ".." && !part.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(part); };
  const packageRoots = new Set([root]);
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
      pending.catch(() => {});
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
  const pendingIo: PendingIoSpec[] = [];
  const ioConcurrency = 32;
  async function executeIoSpecs(specs: readonly PendingIoSpec[]): Promise<void> {
    if (!specs.length) return;
    const effects = await mapWithLimit(specs, ioConcurrency, async (spec): Promise<ResolvedIoEffect> => {
      const base = spec.baseRel ? resolve(root, spec.baseRel) : root;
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
        packageRoots.add(effect.canonical);
        if (effect.copyContents) dependencyDirectories.add(effect.canonical);
        else linkedDirectories.add(effect.canonical);
      } else if (effect.kind === "file") {
        dependencyFiles.add(effect.path);
      }
    }
  }
  async function drainPendingIo(record?: PendingIoSpec[]): Promise<void> {
    while (pendingIo.length) {
      const specs = pendingIo.splice(0, pendingIo.length);
      if (record) record.push(...specs);
      await executeIoSpecs(specs);
    }
  }
  const baseRelOf = (base: string) => base === root ? "" : relative(root, base);
  function inspectYarnPatch(value: string, base: string): boolean {
    if (!value.includes(":")) return false;
    const patch = value.match(/(?:^|@)patch:([^#]+)#(.+?)(?:::.*)?$/i);
    if (!patch) return false;
    inspect(decodeURIComponent(patch[1]!), base, true);
    const baseRel = baseRelOf(base);
    for (const source of patch[2]!.split("&")) {
      const path = decodeURIComponent(source).replace(/^optional!/, "");
      if (/^~?builtin<compat\/[a-z\d._/-]+>$/i.test(path)) continue;
      if (!path.startsWith("~/")) {
        pendingIo.push({ kind: "invalid-yarn-patch", value: encodeURIComponent(path), baseRel });
        continue;
      }
      pendingIo.push({ kind: "patch", value: encodeURIComponent(path.slice(2)), baseRel: "" });
    }
    return true;
  }
  function inspectPnpmPatches(value: unknown, base: string, isLockfile: boolean): void {
    if (!isRuntimeRecord(value)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCHES_INVALID();
    const baseRel = baseRelOf(base);
    for (const entry of Object.values(value)) {
      if (isLockfile && hasRuntimeType(entry, "string") && /^[a-f\d]{64}$/.test(entry)) continue;
      const path = hasRuntimeType(entry, "string") ? entry : isRuntimeRecord(entry) ? entry.path : undefined;
      if (!hasRuntimeType(path, "string")) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_PATCH_PATH_INVALID();
      pendingIo.push({ kind: "patch", value: path, baseRel });
    }
  }
  function inspect(value: unknown, base: string, dependency = false, field = "", npmPackageEntry = false): void {
    if (typeof value === "string") {
      const hasColon = value.includes(":");
      const isSource = dependency || sourceFields.has(field);
      if (!hasColon) {
        if (field === "workspaces") { pendingIo.push({ kind: "path", value, baseRel: baseRelOf(base), workspace: true }); return; }
        if (!isSource) {
          if (field === "directory") pendingIo.push({ kind: "local", value, baseRel: baseRelOf(base), copyContents: true });
          return;
        }
        if (value.includes("%") || value.includes("/") || value.includes("@")) checkDownloadSource(value);
        if (dependency || localPathFields.has(field)) {
          const first = value.charCodeAt(0);
          if ((first === 46 || first === 47 || first === 92 || first === 126) && localPathPrefix.test(value)) {
            pendingIo.push({ kind: "local", value, baseRel: baseRelOf(base), copyContents: true });
          } else if (field === "directory") {
            pendingIo.push({ kind: "local", value, baseRel: baseRelOf(base), copyContents: true });
          }
        }
        return;
      }
      const source = unwrapYarnVirtualSource(value);
      if (source !== value) { inspect(source, base, dependency, field); return; }
      if (field === "workspaces") { pendingIo.push({ kind: "path", value, baseRel: baseRelOf(base), workspace: true }); return; }
      if (isSource && inspectYarnPatch(value, base)) return;
      if (isSource) checkDownloadSource(value);
      if (gitHostLocalPattern.test(value) && !gitProtocolPattern.test(value)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_GIT_HOST_LOCAL();
      const local = value.match(localProtocolPattern);
      if (local) {
        pendingIo.push({ kind: "local", value: local[2]!, baseRel: baseRelOf(base), copyContents: local[1]!.toLowerCase() === "file" });
      } else if ((dependency || localPathFields.has(field)) && localPathPrefix.test(value)) {
        pendingIo.push({ kind: "local", value, baseRel: baseRelOf(base), copyContents: true });
      } else if (field === "directory") {
        pendingIo.push({ kind: "local", value, baseRel: baseRelOf(base), copyContents: true });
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
      pendingIo.push({ kind: "local", value: value.resolved, baseRel: "", copyContents: false });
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
        const baseRel = baseRelOf(base);
        for (const importer in entry) {
          if (!Object.hasOwn(entry, importer)) continue;
          pendingIo.push({ kind: "path", value: importer, baseRel, workspace: false });
          inspect(entry[importer], resolve(base, importer));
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
  async function selectWorkspaces(patterns: unknown, directory: string): Promise<void> {
    if (!Array.isArray(patterns)) return;
    const values = patterns.filter(value => hasRuntimeType(value, "string"));
    for (const value of values) await checkPath(value, directory, true);
    const exclude = ["**/node_modules/**", "**/.git/**", ...values.filter(value => value.startsWith("!")).map(value => value.replace(/^!+/, ""))];
    for (const pattern of values.filter(value => !value.startsWith("!"))) {
      for await (const match of glob(pattern, { cwd: directory, exclude })) {
        const path = resolve(directory, match);
        const canonical = await cachedRealpath(path);
        if (!inside(canonical)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_SYMLINK_OUTSIDE();
        if ((await cachedStat(path))?.isDirectory()) packageRoots.add(canonical);
      }
    }
  }
  async function visit(directory: string): Promise<void> {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if ([".git", "node_modules"].includes(entry.name)) continue;
      if (npm && entry.name === ".npmrc" && directory !== root) continue;
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        if (inputNames.has(entry.name)) throw presetsErrorDiagnostics.PRESETS_DEPENDENCY_INPUT_SYMLINK();
      } else if (entry.isDirectory()) continue;
      else if (inputNames.has(entry.name)) {
        const source = await readFile(path, "utf8");
        if (/^<{7} /m.test(source)) throw presetsErrorDiagnostics.PRESETS_GITHUB_DEPENDENCY_CONFLICT({ file: relative(root, path) });
        hash.update(relative(root, path)).update("\0").update(source).update("\0");
        if (inputs) inputs[relative(root, path)] = createHash("sha256").update(source).digest("hex");
        if (entry.name === ".npmrc") { validateNpmConfig(source); continue; }
        if (entry.name === ".yarnrc.yml") continue;
        if (entry.name === "pnpm-lock.yaml") {
          const rootLockfile = directory === root ? lockfile : undefined;
          if (rootLockfile?.parsed?.source === source) {
            if (rootLockfile.parsed.ioSpecs) {
              await executeIoSpecs(rootLockfile.parsed.ioSpecs);
            } else {
              for (const value of rootLockfile.parsed.values) {
                inspect(value, directory, false, entry.name);
                await drainPendingIo();
              }
            }
            continue;
          }
          const documents = parseAllDocuments(source);
          const values: unknown[] = [];
          const ioSpecs: PendingIoSpec[] | undefined = rootLockfile ? [] : undefined;
          for (const document of documents) {
            if (document.errors.length) throw document.errors[0];
            const value: unknown = document.toJS();
            inspect(value, directory, false, entry.name);
            await drainPendingIo(ioSpecs);
            if (rootLockfile) values.push(value);
          }
          if (rootLockfile && !rootLockfile.parsed) {
            const changed = documents.map(document => document.delete("pnpmfileChecksum")).some(Boolean);
            rootLockfile.parsed = { source, values, withoutHook: changed ? documents.map(String).join("") : undefined, ioSpecs };
          }
          continue;
        }
        let data: unknown;
        if (entry.name === "yarn.lock") {
          data = parseSyml(/^__metadata:/m.test(source) ? source : `# yarn lockfile v1\n${source}`);
          if (!isRuntimeRecord(data) || Object.values(data).some(value => !isRuntimeRecord(value))) throw presetsErrorDiagnostics.PRESETS_YARN_LOCKFILE_INVALID();
        } else data = entry.name.endsWith(".json") ? JSON.parse(source) : parse(source);
        inspect(data, directory, false, entry.name);
        await drainPendingIo();
        if (entry.name === "package.json" && !pnpm && isRuntimeRecord(data)) {
          await selectWorkspaces(Array.isArray(data.workspaces) ? data.workspaces : isRuntimeRecord(data.workspaces) ? data.workspaces.packages : undefined, directory);
        }
        if (entry.name === "pnpm-workspace.yaml" && isRuntimeRecord(data)) {
          for (const [key, value] of Object.entries(data)) {
            if (!workspaceFields.has(key) && !supportedSetting(key, value)) throw presetsErrorDiagnostics.PRESETS_PNPM_CONFIG_UNSUPPORTED({ key });
          }
          if (pnpm) await selectWorkspaces(data.packages ?? ["**"], directory);
        }
      }
    }
  }
  for (const directory of packageRoots) await visit(directory);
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
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await collectDependencyFiles(path);
      else if (entry.isFile()) dependencyFiles.add(path);
      else throw presetsErrorDiagnostics.PRESETS_LOCAL_DEPENDENCY_CONTENTS_INVALID();
    }
  }
  for (const directory of dependencyDirectories) await collectDependencyFiles(directory);
  for (const path of [...new Set([...dependencyFiles, ...linkedBinFiles])].sort()) {
    hash.update(relative(root, path)).update("\0");
    const info = linkedBinFiles.has(path) ? await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    }) : await stat(path);
    if (!info) {
      hash.update("missing-bin\0");
      if (inputs) inputs[relative(root, path)] = "missing";
      continue;
    }
    if (linkedBinFiles.has(path) && !info.isFile()) throw presetsErrorDiagnostics.PRESETS_LINKED_BIN_NOT_FILE();
    hash.update(info.mode & 0o111 ? "executable\0" : "regular\0");
    const file = createHash("sha256").update(info.mode & 0o111 ? "executable\0" : "regular\0");
    for await (const chunk of createReadStream(path)) {
      hash.update(chunk);
      file.update(chunk);
    }
    hash.update("\0");
    if (inputs) inputs[relative(root, path)] = file.digest("hex");
  }
  return hash.digest("hex");
}
