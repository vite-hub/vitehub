import { mapWithLimit } from "@vite-hub/internal/concurrency";
import { githubStoreCapabilities } from "../../core/capabilities.ts"
import { posix } from "node:path";

import { assertWorkspaceDigest, isWorkspaceConflict, workspaceConflict, workspaceError } from "../../core/errors.ts";
import { createWorkspaceGlobMatcher } from "../../core/glob.ts";
import {
  contentStreamToBytes,
  contentToBytes,
  createWorkspaceExclusionMatcher,
  normalizeSafeWorkspacePath,
  normalizeSafeWorkspacePattern,
  normalizeWorkspacePath,
  pathInWorkspaceRoots,
} from "../../core/path.ts";
import { createSnapshotFromEntries, diffSnapshots } from "../../storage/utils.ts";
import { workspaceStoreDiscard } from "../../storage/discard.ts";
import { provideWorkspaceStoreTarget } from "../../storage/target.ts";
import { replaceStorePath, type WorkspaceReplacement } from "../../storage/replacement.ts";
import { provideWorkspaceRevisionMaterializer, type WorkspaceRevisionMaterializer } from "../../storage/materialization.ts";
import {
  commitGitHubChanges,
  connectGitHubRepository,
  githubBranchMovedConflict,
  gitBlobSha,
  gitFileMode,
  joinGitPath,
  preloadGitHubFiles,
  readCurrentHead,
  readGitHubArchive,
  readGitHubBranchState,
  readGitHubFile,
  readGitHubTree,
  requireGitHubOption,
  resolveGitHubBranchOption,
  resolveGitHubRefsOption,
  resolveGitHubRepositoryOption,
  resolveGitHubRootOption,
  resolveGitHubCredential,
  type GitFileMode,
  type GitHubBranchState,
  type GitHubRepository,
  type GitHubTreeEntry,
} from "./shared.ts";
import { createGitHubWorkspaceHistory, githubHeadCacheMs } from "./history.ts";

import type {
  DiffOptions,
  GitHubWorkspaceStoreOptions,
  GlobOptions,
  ListOptions,
  MkdirOptions,
  RmOptions,
  SnapshotOptions,
  WorkspaceDiff,
  WorkspaceEntry,
  WorkspaceFile,
  WorkspaceRebaseOptions,
  WorkspaceSnapshot,
  WorkspaceStat,
  WorkspaceStreamFile,
  WorkspaceStore,
  WorkspaceStoreHistory,
} from "../../core/types.ts";

interface GitHubWorkspaceStoreFile {
  bytes?: Uint8Array;
  gitSha: string;
  mode?: string;
  mediaType?: string;
  metadata?: Record<string, unknown>;
  path: string;
  size?: number;
}

const fileMetadataPrefix = ".vitehub/file-metadata/";
const githubMetadataReadConcurrency = 16;

function isFileMetadataPath(path: string): boolean {
  return path.startsWith(fileMetadataPrefix) && path.endsWith(".json");
}

function fileMetadataPath(path: string): string {
  return `${fileMetadataPrefix}${encodeURIComponent(path)}.json`;
}

function filePathFromMetadataPath(path: string): string {
  try {
    return decodeURIComponent(path.slice(fileMetadataPrefix.length, -5));
  }
  catch {
    return "";
  }
}

function portableMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(metadata).filter(([key]) => key !== "gitMode" && key !== "symlinkTarget"));
}

function fileAttributesBytes(file: Pick<GitHubWorkspaceStoreFile, "mediaType" | "metadata">): Uint8Array | undefined {
  const metadata = file.metadata && portableMetadata(file.metadata);
  if (file.mediaType === undefined && (!metadata || Object.keys(metadata).length === 0)) return undefined;
  return contentToBytes(JSON.stringify({
    ...(file.mediaType === undefined ? {} : { mediaType: file.mediaType }),
    ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
  }));
}

function parseFileAttributes(bytes: Uint8Array): { mediaType?: string; metadata?: Record<string, unknown> } {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const record = value as Record<string, unknown>;
    const metadata = record.metadata;
    return {
      ...(typeof record.mediaType === "string" ? { mediaType: record.mediaType } : {}),
      ...(metadata && typeof metadata === "object" && !Array.isArray(metadata) ? { metadata: portableMetadata(metadata as Record<string, unknown>) } : {}),
    };
  }
  catch {
    return {};
  }
}

function sameFileAttributes(left: Pick<GitHubWorkspaceStoreFile, "mediaType" | "metadata"> | undefined, right: Pick<GitHubWorkspaceStoreFile, "mediaType" | "metadata">): boolean {
  return left?.mediaType === right.mediaType && JSON.stringify(left?.metadata) === JSON.stringify(right.metadata);
}

function sameGitHubTreeEntry(
  left: GitHubTreeEntry | undefined,
  right: GitHubTreeEntry | undefined,
): boolean {
  return left?.sha === right?.sha && left?.mode === right?.mode;
}

function matchesGitHubRemote(
  file: GitHubWorkspaceStoreFile | undefined,
  remote: GitHubTreeEntry | undefined,
): boolean {
  return (
    file?.gitSha === remote?.sha && (file ? gitHubFileMode(file.metadata) : undefined) === remote?.mode
  );
}

function githubRemoteFile(
  path: string,
  entry: GitHubTreeEntry,
  attributes?: { mediaType?: string; metadata?: Record<string, unknown> },
): GitHubWorkspaceStoreFile {
  const treeMetadata = gitHubFileMetadata(entry);
  const metadata = treeMetadata || attributes?.metadata
    ? { ...treeMetadata, ...attributes?.metadata }
    : undefined;
  return {
    gitSha: entry.sha,
    ...(attributes?.mediaType === undefined ? {} : { mediaType: attributes.mediaType }),
    ...(metadata ? { metadata } : {}),
    path,
    size: entry.size,
  };
}

function isReservedWorkspacePath(path: string): boolean {
  const root = normalizeWorkspacePath(path).split("/")[0]?.toLowerCase();
  return root === ".git" || root === ".vitehub";
}

function readStringMetadata(metadata: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return Object.prototype.toString.call(value) === "[object String]" ? String(value) : undefined;
}

function gitHubFileMetadata(entry: GitHubTreeEntry): Record<string, unknown> | undefined {
  return entry.mode === "100644" ? undefined : { gitMode: entry.mode };
}

function gitHubFileMode(metadata: Record<string, unknown> | undefined): GitFileMode {
  return gitFileMode(metadata?.gitMode);
}

function inheritedGitHubFileMetadata(
  file: WorkspaceFile,
  current: GitHubWorkspaceStoreFile | undefined,
): Record<string, unknown> | undefined {
  if (file.metadata) return file.metadata;
  return current?.metadata?.gitMode === "100755" ? current.metadata : undefined;
}

function parentDirectories(path: string): string[] {
  const parts = normalizeWorkspacePath(path).split("/").filter(Boolean);
  const directories: string[] = [];
  for (let index = 1; index < parts.length; index++)
    directories.push(parts.slice(0, index).join("/"));
  return directories;
}

function resolveSymlinkTarget(path: string, bytes: Uint8Array): string | undefined {
  const target = gitSymlinkTargetFromBytes(bytes);
  if (!target || target.startsWith("/")) return;
  const base = path.split("/").slice(0, -1).join("/");
  const resolved = posix.normalize(base ? `${base}/${target}` : target);
  if (!resolved || resolved === "." || resolved === ".." || resolved.startsWith("../")) return;
  return normalizeSafeWorkspacePath(resolved);
}

function gitSymlinkTargetFromBytes(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes).replace(/\0/g, "");
}

async function waitForGitHubOperation<T>(read: Promise<T>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!signal) return await read;
  return await new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void read.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

class GitHubWorkspaceStore implements WorkspaceStore {
  readonly capabilities = githubStoreCapabilities
  #sessionArchive: { revision: string; read: Promise<Uint8Array> } | undefined;
  #baseline: WorkspaceSnapshot | undefined;
  #baselineRefSha: string | undefined;
  #dirty = false;
  #files = new Map<string, GitHubWorkspaceStoreFile>();
  #loadedAt = 0;
  #mutationQueue: Promise<void> = Promise.resolve();
  #ready: Promise<void> | undefined;
  #remoteFiles = new Map<string, GitHubTreeEntry>();
  #remoteMetadataFiles = new Map<string, GitHubTreeEntry>();
  #resolved: { branch: string; client: GitHubRepository; repository: string; root: string } | undefined;
  #history: WorkspaceStoreHistory | undefined;

  constructor(
    private options: GitHubWorkspaceStoreOptions,
    private workspaceName: string,
  ) {
    provideWorkspaceStoreTarget(this, () => this.#storeTarget());
    provideWorkspaceRevisionMaterializer(this, this.#revisionMaterializer);
  }

  get #connection() {
    return this.#resolved ||= (() => {
      const repository = requireGitHubOption(
        "a repository",
        resolveGitHubRepositoryOption(this.options),
      );
      return {
        branch: resolveGitHubBranchOption(this.options),
        client: connectGitHubRepository(repository, resolveGitHubCredential(this.options)),
        repository,
        root: resolveGitHubRootOption(this.options, this.workspaceName),
      };
    })();
  }

  get #branch() { return this.#connection.branch; }
  get #client() { return this.#connection.client; }
  get #repository() { return this.#connection.repository; }
  get #root() { return this.#connection.root; }

  get history(): WorkspaceStoreHistory {
    return this.#history ||= createGitHubWorkspaceHistory(() => ({
      branch: this.#branch,
      client: this.#client,
      refs: resolveGitHubRefsOption(this.options),
      repository: this.#repository,
      root: this.#root,
    }));
  }

  async [workspaceStoreDiscard](): Promise<void> {
    await this.#mutate(async () => {
      this.#dirty = false;
      this.#ready = undefined;
      this.#baseline = undefined;
      this.#baselineRefSha = undefined;
    });
  }

  #storeTarget() {
    return {
      provider: "github" as const,
      branch: this.#branch,
      repository: this.#repository,
      ...(this.options.database === undefined ? {} : { database: this.options.database }),
    };
  }

  #revisionMaterializer: WorkspaceRevisionMaterializer = {
    currentRevision: async (options?: { abortSignal?: AbortSignal; refresh?: boolean }) => {
      await waitForGitHubOperation(
        this.#mutate(async () => await this.#ensure({ refresh: options?.refresh !== false })),
        options?.abortSignal,
      );
      return this.#baselineRefSha!;
    },
    materializeRevision: async (options?: { abortSignal?: AbortSignal; paths?: readonly string[] }) => {
      await waitForGitHubOperation(
        this.#mutate(async () => await this.#ensure({ refresh: true })),
        options?.abortSignal,
      );
      const revision = this.#baselineRefSha!;
      const paths = options?.paths;
      const roots = paths && new Set(paths);
      let files = 0;
      for (const path of this.#remoteFiles.keys()) {
        if (!isReservedWorkspacePath(path) && (!roots || pathInWorkspaceRoots(path, roots))) files++;
      }
      const archive = !this.#dirty && paths === undefined
        ? await waitForGitHubOperation(this.#readSessionArchive(revision), options?.abortSignal)
        : undefined;
      return {
        ...(!this.#dirty && archive ? { archive: archive.slice() } : {}),
        files,
        paths,
        revision,
        root: this.#root,
      };
    },
  };

  #readSessionArchive(revision: string) {
    if (this.#sessionArchive?.revision === revision) return this.#sessionArchive.read;
    const entry = { revision, read: readGitHubArchive(this.#client, revision) };
    this.#sessionArchive = entry;
    void entry.read.catch(() => {
      if (this.#sessionArchive === entry) this.#sessionArchive = undefined;
    });
    return entry.read;
  }

  async readFile(path: string): Promise<WorkspaceFile | undefined> {
    const normalized = normalizeSafeWorkspacePath(path);
    await this.#mutate(async () => await this.#ensure({ refresh: "expired" }));
    return await this.#readWorkspaceFile(normalized);
  }

  async writeFile(path: string, file: WorkspaceFile): Promise<void> {
    await this.#mutate(async () => {
      const normalized = normalizeSafeWorkspacePath(path);
      await this.#ensure({ refresh: "expired" });
      await this.#writeFile(normalized, file);
    });
  }

  async writeFileConditional(path: string, file: WorkspaceFile, ifDigest: string | null): Promise<void> {
    await this.#mutate(async () => {
      const normalized = normalizeSafeWorkspacePath(path);
      await this.#ensure({ refresh: true });
      assertWorkspaceDigest(normalized, ifDigest, this.#files.get(normalized)?.gitSha);
      await this.#writeFile(normalized, file);
    });
  }

  async #writeFile(normalized: string, file: WorkspaceFile, inheritMetadata = true): Promise<void> {
    const current = this.#files.get(normalized);
    const metadata = inheritMetadata ? inheritedGitHubFileMetadata(file, current) : file.metadata;
    const symlinkTarget = readStringMetadata(metadata, "symlinkTarget");
    const content = gitHubFileMode(metadata) === "120000" && symlinkTarget !== undefined
      ? symlinkTarget
      : file.content;
    const bytes = contentToBytes(content);
    const gitSha = await gitBlobSha(bytes);
    if (current?.gitSha === gitSha) {
      if (gitHubFileMode(current.metadata) !== gitHubFileMode(metadata) || !sameFileAttributes(current, { mediaType: file.mediaType, metadata })) this.#dirty = true;
      this.#files.set(normalized, {
        ...current,
        bytes,
        mediaType: file.mediaType,
        metadata,
        size: bytes.byteLength,
      });
      return;
    }
    this.#files.set(normalized, {
      bytes,
      gitSha,
      mediaType: file.mediaType,
      metadata,
      path: normalized,
      size: bytes.byteLength,
    });
    this.#dirty = true;
  }

  #mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation);
    this.#mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  async writeFileStream(path: string, file: WorkspaceStreamFile): Promise<WorkspaceStat & { digest: string }> {
    const content = await contentStreamToBytes(file.content);
    await this.writeFile(path, {
      path: file.path,
      content,
      mediaType: file.mediaType,
      metadata: file.metadata,
    });
    return {
      digest: await gitBlobSha(content),
      mediaType: file.mediaType,
      path: normalizeSafeWorkspacePath(path),
      size: content.byteLength,
      type: "file",
    };
  }

  async list(prefix = "", options: ListOptions = {}): Promise<WorkspaceEntry[]> {
    return await this.#listCurrent(prefix, options);
  }

  async glob(pattern: string | string[], options: GlobOptions = {}): Promise<WorkspaceEntry[]> {
    const patterns = Array.isArray(pattern)
      ? pattern.map(normalizeSafeWorkspacePattern)
      : normalizeSafeWorkspacePattern(pattern);
    const { cwd, matches } = createWorkspaceGlobMatcher(patterns, options);
    return await this.#listCurrent(cwd, { recursive: true }, matches);
  }

  async #listCurrent(prefix: string, options: ListOptions, matches?: (path: string) => boolean): Promise<WorkspaceEntry[]> {
    return await this.#mutate(async () => {
      const normalizedPrefix = normalizeSafeWorkspacePath(prefix, { allowEmpty: true });
      await this.#ensure({ refresh: true });
      return await this.#listEntries(normalizedPrefix, { ...options, matches });
    });
  }

  async stat(path: string): Promise<WorkspaceStat | undefined> {
    return await this.#mutate(async () => {
      const normalized = normalizeSafeWorkspacePath(path);
      await this.#ensure({ refresh: true });
      const file = this.#files.get(normalized);
      if (file && !isReservedWorkspacePath(normalized)) return this.#fileEntry(file);
      if (this.#directoryExists(normalized)) return { path: normalized, type: "directory" };
    });
  }

  async mkdir(path: string, _options: MkdirOptions = {}): Promise<void> {
    normalizeSafeWorkspacePath(path);
  }

  async [replaceStorePath]({ path, files, removeTree }: WorkspaceReplacement): Promise<void> {
    await this.#mutate(async () => {
      const normalized = normalizeSafeWorkspacePath(path);
      await this.#ensure({ refresh: "expired" });
      if (!removeTree) return await this.#writeFile(normalized, files[0]!, false);
      const previous = this.#files;
      const dirty = this.#dirty;
      this.#files = new Map(previous);
      try {
        if (this.#files.delete(normalized)) this.#dirty = true;
        for (const child of this.#publicDescendants(normalized)) {
          this.#files.delete(child);
          this.#dirty = true;
        }
        for (const file of files) await this.#writeFile(normalizeSafeWorkspacePath(file.path), file, false);
      } catch (error) {
        this.#files = previous;
        this.#dirty = dirty;
        throw error;
      }
    });
  }

  async rm(path: string, options: RmOptions = {}): Promise<void> {
    await this.#mutate(async () => {
      const normalized = normalizeSafeWorkspacePath(path);
      await this.#ensure({ refresh: "expired" });
      const file = this.#files.get(normalized);
      if (options.ifDigest !== undefined) assertWorkspaceDigest(path, options.ifDigest, file ? (await this.#fileEntry(file)).digest : undefined)
      const removedFile = Boolean(file && !isReservedWorkspacePath(normalized));
      if (removedFile) {
        this.#files.delete(normalized);
        this.#dirty = true;
        if (!options.recursive) return;
      }

      const children = this.#publicDescendants(normalized);
      const hasDirectory = children.length > 0;
      if (!hasDirectory) {
        if (removedFile || options.force) return;
        throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`);
      }
      if (children.length && !options.recursive) {
        throw workspaceError(`[vitehub] Workspace directory is not empty: ${path}.`);
      }

      for (const child of children) this.#files.delete(child);
      this.#dirty = true;
    });
  }

  async snapshot(options: SnapshotOptions = {}): Promise<WorkspaceSnapshot> {
    return await this.#mutate(async () => await this.#snapshot(options));
  }

  async rebase(options: WorkspaceRebaseOptions = {}): Promise<void> {
    await this.#mutate(async () => {
      await this.#ensure({ refresh: false });
      await this.#rebase(options);
    });
  }

  async #rebase(options: WorkspaceRebaseOptions, loaded?: GitHubBranchState): Promise<void> {
    const remote = loaded ?? await readGitHubBranchState({
      branch: this.#branch,
      repository: this.#client,
      root: this.#root,
    });
    const remoteFiles = new Map([...remote.files].filter(([path]) => !isFileMetadataPath(path)));
    const remoteMetadataFiles = new Map([...remote.files].filter(([path]) => isFileMetadataPath(path)));
    const remoteAttributes = await this.#readRemoteFileAttributes(remote.refSha, remoteMetadataFiles);
    const takeRemote = new Set(options.takeRemote);
    const shouldTakeRemote = (path: string) => takeRemote.size > 0 && pathInWorkspaceRoots(path, takeRemote);
    const local = new Map(this.#files);
    const previousRemoteFiles = this.#remoteFiles;
    const previousRemoteMetadataFiles = this.#remoteMetadataFiles;
    const changed = new Set([...previousRemoteFiles.keys(), ...local.keys()]);
    if (remote.refSha === this.#baselineRefSha) {
      for (const path of changed) {
        if (!shouldTakeRemote(path)) continue;
        const file = remoteFiles.get(path);
        if (file) this.#files.set(path, githubRemoteFile(path, file, remoteAttributes.get(path)));
        else this.#files.delete(path);
      }
      this.#dirty = await this.#hasRemoteChanges();
      return;
    }

    const conflicts: string[] = [];
    for (const path of changed) {
      if (await this.#matchesRemote(
        local.get(path),
        previousRemoteFiles.get(path),
        previousRemoteMetadataFiles.get(fileMetadataPath(path)),
      )) {
        changed.delete(path);
        continue;
      }
      const previous = previousRemoteFiles.get(path);
      const current = remoteFiles.get(path);
      const previousMetadata = previousRemoteMetadataFiles.get(fileMetadataPath(path));
      const currentMetadata = remoteMetadataFiles.get(fileMetadataPath(path));
      if (
        (!sameGitHubTreeEntry(previous, current) || !sameGitHubTreeEntry(previousMetadata, currentMetadata)) &&
        !shouldTakeRemote(path) &&
        !await this.#matchesRemote(local.get(path), current, currentMetadata)
      ) conflicts.push(path);
    }
    if (conflicts.length) {
      conflicts.sort();
      throw workspaceConflict(
        `[vitehub] GitHub Workspace Store rebase conflict for ${this.#repository}@${this.#branch}: ${conflicts.join(", ")} changed locally and remotely.`,
        { details: { branch: this.#branch, paths: conflicts, repository: this.#repository } },
      );
    }

    this.#baselineRefSha = remote.refSha;
    this.#loadedAt = Date.now();
    this.#remoteFiles = remoteFiles;
    this.#remoteMetadataFiles = remoteMetadataFiles;
    this.#files = new Map(
      [...remoteFiles].map(([path, entry]) => [path, githubRemoteFile(path, entry, remoteAttributes.get(path))]),
    );
    this.#baseline = await createSnapshotFromEntries(
      await this.#listEntries("", { recursive: true }, false),
      "github-workspace-store-rebase",
    );

    for (const path of changed) {
      if (shouldTakeRemote(path)) continue;
      const file = local.get(path);
      if (file) this.#files.set(path, file);
      else this.#files.delete(path);
    }
    this.#dirty = await this.#hasRemoteChanges();
  }

  async #snapshot(options: SnapshotOptions, retry = true): Promise<WorkspaceSnapshot> {
    await this.#ensure({ refresh: "expired" });
    const snapshot = await createSnapshotFromEntries(
      await this.#listEntries("", { recursive: true }),
      options.name,
    );

    if (!this.#dirty) {
      this.#baseline = snapshot;
      return snapshot;
    }

    const remote = await readGitHubBranchState({
      branch: this.#branch,
      repository: this.#client,
      root: this.#root,
    });
    if (this.#baselineRefSha && remote.refSha !== this.#baselineRefSha) {
      if (retry) {
        await this.#rebase({}, remote);
        return await this.#snapshot(options, false);
      }
      throw githubBranchMovedConflict({
        actualHead: remote.refSha,
        branch: this.#branch,
        expectedHead: this.#baselineRefSha,
        repository: this.#repository,
      });
    }
    const remoteFiles = new Map([...remote.files].filter(([path]) => !isFileMetadataPath(path)));
    const remoteMetadataFiles = new Map([...remote.files].filter(([path]) => isFileMetadataPath(path)));
    this.#remoteFiles = remoteFiles;
    this.#remoteMetadataFiles = remoteMetadataFiles;
    this.#baselineRefSha = remote.refSha;

    const changedFiles = [...this.#files.values()].filter(
      (file) => !matchesGitHubRemote(file, this.#remoteFiles.get(file.path)),
    );
    const changedMetadataFiles = (await Promise.all([...this.#files.values()].map(async file => {
      const bytes = fileAttributesBytes(file);
      const remote = this.#remoteMetadataFiles.get(fileMetadataPath(file.path));
      if (!bytes) return undefined;
      return remote?.sha === await gitBlobSha(bytes) ? undefined : file;
    }))).filter((file): file is GitHubWorkspaceStoreFile => Boolean(file));
    const deletePaths = [...this.#remoteFiles]
      .filter(([path]) => !this.#files.has(path))
      .map(([, entry]) => entry.path)
      .concat([...this.#remoteMetadataFiles]
        .filter(([path]) => !this.#files.has(filePathFromMetadataPath(path)) || !fileAttributesBytes(this.#files.get(filePathFromMetadataPath(path))!))
        .map(([, entry]) => entry.path));

    if (!changedFiles.length && !changedMetadataFiles.length && !deletePaths.length) {
      this.#dirty = false;
      this.#baseline = snapshot;
      return snapshot;
    }

    const files = await Promise.all(changedFiles.map(async file => ({
      bytes: await this.#readFileBytes(file),
      fullPath: joinGitPath(this.#root, file.path),
      mode: gitHubFileMode(file.metadata),
    })));
    for (const file of changedMetadataFiles) {
      const bytes = fileAttributesBytes(file);
      if (bytes) files.push({ bytes, fullPath: joinGitPath(this.#root, fileMetadataPath(file.path)), mode: "100644" });
    }
    let commitSha: string;
    try {
      commitSha = await commitGitHubChanges({
        branch: this.#branch,
        branchExists: remote.branchExists,
        deletePaths,
        files,
        message: options.name || "chore: update workspace snapshot",
        ...(options.author ? { author: options.author } : {}),
        parentSha: this.#baselineRefSha,
        remoteModes: new Map([...this.#remoteFiles.values()].map(entry => [entry.path, entry.mode])),
        repository: this.#client,
      });
    }
    catch (error) {
      if (!retry || !isWorkspaceConflict(error)) throw error;
      await this.#rebase({});
      return await this.#snapshot(options, false);
    }

    this.#dirty = false;
    this.#baselineRefSha = commitSha;
    this.#loadedAt = Date.now();
    this.#remoteFiles = this.#toRemoteFiles();
    this.#remoteMetadataFiles = await this.#toRemoteMetadataFiles();
    this.#baseline = { ...snapshot, id: commitSha };
    return this.#baseline;
  }

  async diff(options: DiffOptions = {}): Promise<WorkspaceDiff> {
    return await this.#mutate(async () => {
      await this.#ensure({ refresh: true });
      const fromSnapshot = options.from || this.#baseline;
      const from = fromSnapshot && {
        ...fromSnapshot,
        entries: Object.fromEntries(Object.entries(fromSnapshot.entries).map(([path, entry]) => [path, {
          ...entry,
          ...(entry.metadata?.gitMode === "120000"
            ? { metadata: { ...entry.metadata, symlinkTarget: undefined } }
            : {}),
        }])),
      };
      const to = await createSnapshotFromEntries(await this.#listEntries("", { recursive: true }, false));
      return diffSnapshots(from, to);
    });
  }

  async getMeta(key: string): Promise<unknown> {
    return await this.#mutate(async () => {
      await this.#ensure({ refresh: true });
      const file = await this.#readWorkspaceFile(this.#metaPath(key));
      if (!file?.bytes.byteLength) return undefined;
      return JSON.parse(new TextDecoder().decode(file.bytes));
    });
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.#mutate(async () => {
      const path = this.#metaPath(key);
      await this.#ensure({ refresh: "expired" });
      if (value === undefined) {
        if (this.#files.delete(path)) this.#dirty = true;
        return;
      }
      const bytes = new TextEncoder().encode(JSON.stringify(value));
      this.#files.set(path, {
        bytes,
        gitSha: await gitBlobSha(bytes),
        path,
        size: bytes.byteLength,
      });
      this.#dirty = true;
    });
  }

  async #ensure(options: { refresh: boolean | "expired" }): Promise<void> {
    const wasReady = !!this.#ready;
    this.#ready ||= this.#load().catch((error: unknown) => {
      this.#ready = undefined;
      throw error;
    });
    await this.#ready;
    if (!wasReady || this.#dirty || !options.refresh) return;
    if (options.refresh === "expired" && Date.now() - this.#loadedAt < githubHeadCacheMs) return;
    await this.#load();
  }

  async #matchesRemote(
    file: GitHubWorkspaceStoreFile | undefined,
    remote: GitHubTreeEntry | undefined,
    remoteMetadata: GitHubTreeEntry | undefined,
  ): Promise<boolean> {
    if (!matchesGitHubRemote(file, remote)) return false;
    const attributes = file && fileAttributesBytes(file);
    if (!attributes) return !remoteMetadata;
    return remoteMetadata?.sha === await gitBlobSha(attributes);
  }

  async #hasRemoteChanges(): Promise<boolean> {
    const paths = new Set([...this.#remoteFiles.keys(), ...this.#files.keys()]);
    for (const path of paths) {
      if (!await this.#matchesRemote(
        this.#files.get(path),
        this.#remoteFiles.get(path),
        this.#remoteMetadataFiles.get(fileMetadataPath(path)),
      )) return true;
    }
    return false;
  }

  async #readRemoteFileAttributes(
    refSha: string,
    remoteMetadataFiles: ReadonlyMap<string, GitHubTreeEntry>,
  ): Promise<Map<string, { mediaType?: string; metadata?: Record<string, unknown> }>> {
    const attributes = new Map<string, { mediaType?: string; metadata?: Record<string, unknown> }>();
    if (!remoteMetadataFiles.size) return attributes;
    await preloadGitHubFiles(this.#client, refSha, [...remoteMetadataFiles.values()]);
    const entries = [...remoteMetadataFiles];
    const parsed = await mapWithLimit(entries, githubMetadataReadConcurrency, async ([path, entry]) => {
      const bytes = await readGitHubFile(this.#client, entry, refSha);
      return [filePathFromMetadataPath(path), parseFileAttributes(bytes)] as const;
    });
    for (const [path, fileAttributes] of parsed) attributes.set(path, fileAttributes);
    return attributes;
  }

  async #load(): Promise<void> {
    const previousFiles = this.#files;
    let remote: GitHubBranchState;
    if (this.#baselineRefSha && this.#baseline) {
      const currentHead = await readCurrentHead(this.#client, this.#branch);
      if (currentHead === this.#baselineRefSha) {
        this.#loadedAt = Date.now();
        return;
      }
      remote = currentHead
        ? { branchExists: true, files: await readGitHubTree(this.#client, currentHead, this.#root), refSha: currentHead }
        : await readGitHubBranchState({
          branch: this.#branch,
          repository: this.#client,
          root: this.#root,
        });
    }
    else {
      remote = await readGitHubBranchState({
        branch: this.#branch,
        repository: this.#client,
        root: this.#root,
      });
    }
    const remoteFiles = new Map([...remote.files].filter(([path]) => !isFileMetadataPath(path)));
    const remoteMetadataFiles = new Map([...remote.files].filter(([path]) => isFileMetadataPath(path)));
    const attributes = await this.#readRemoteFileAttributes(remote.refSha, remoteMetadataFiles);
    this.#remoteFiles = remoteFiles;
    this.#remoteMetadataFiles = remoteMetadataFiles;
    if (!this.#dirty) {
      this.#files = new Map(
        [...remoteFiles].map(([path, entry]) => {
          const previous = previousFiles.get(path);
          const fileAttributes = attributes.get(path);
          return [path, {
            ...githubRemoteFile(path, entry, fileAttributes),
            ...(previous && previous.gitSha === entry.sha && gitHubFileMode(previous.metadata) === entry.mode
              ? { bytes: previous.bytes }
              : {}),
          }];
        }),
      );
      this.#baseline = await createSnapshotFromEntries(
        await this.#listEntries("", { recursive: true }, false),
        "github-workspace-store-load",
      );
    }
    this.#baselineRefSha = remote.refSha;
    this.#loadedAt = Date.now();
  }

  async #readWorkspaceFile(
    path: string,
    seen = new Set<string>(),
  ): Promise<(WorkspaceFile & { bytes: Uint8Array }) | undefined> {
    const current = this.#files.get(path);
    if (!current) return undefined;
    const currentBytes = await this.#readFileBytes(current);
    if (gitHubFileMode(current.metadata) === "120000" && !seen.has(path)) {
      const target = resolveSymlinkTarget(path, currentBytes);
      if (target && this.#files.has(target)) {
        seen.add(path);
        const resolved = await this.#readWorkspaceFile(target, seen);
        if (resolved) {
          return {
            ...resolved,
            mediaType: current.mediaType ?? resolved.mediaType,
            metadata: await this.#fileMetadata(current) ?? resolved.metadata,
            path,
          };
        }
      }
    }
    return {
      content: currentBytes,
      bytes: currentBytes,
      mediaType: current.mediaType,
      metadata: await this.#fileMetadata(current),
      path,
    };
  }

  async #readFileBytes(file: GitHubWorkspaceStoreFile): Promise<Uint8Array> {
    if (!file.bytes) {
      file.bytes = await readGitHubFile(this.#client, {
        mode: gitHubFileMode(file.metadata),
        path: joinGitPath(this.#root, file.path),
        sha: file.gitSha,
      }, this.#baselineRefSha!);
      file.size = file.bytes.byteLength;
    }
    return file.bytes;
  }

  async #fileMetadata(file: GitHubWorkspaceStoreFile): Promise<Record<string, unknown> | undefined> {
    if (gitHubFileMode(file.metadata) !== "120000" || readStringMetadata(file.metadata, "symlinkTarget") !== undefined) return file.metadata;
    return {
      ...file.metadata,
      symlinkTarget: gitSymlinkTargetFromBytes(await this.#readFileBytes(file)),
    };
  }

  async #listEntries(
    prefix: string,
    options: ListOptions & { matches?: (path: string) => boolean },
    resolveSymlinks = true,
  ): Promise<WorkspaceEntry[]> {
    const isExcluded = createWorkspaceExclusionMatcher(options.exclude);
    const entries = new Map<string, WorkspaceEntry>();
    for (const file of this.#files.values()) {
      if (isReservedWorkspacePath(file.path) || isExcluded(file.path)) continue;
      if (options.matches) {
        if (!options.matches(file.path)) continue;
      } else {
        for (const dir of parentDirectories(file.path)) {
          if (isExcluded(dir)) continue;
          if (this.#entryInPrefix(dir, prefix, options))
            entries.set(dir, { path: dir, type: "directory" });
        }
      }
      if (this.#entryInPrefix(file.path, prefix, options))
        entries.set(file.path, await this.#fileEntry(file, resolveSymlinks));
    }
    return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  #entryInPrefix(path: string, prefix: string, options: ListOptions): boolean {
    if (!prefix) return options.recursive || !path.includes("/");
    if (path === prefix) return false;
    if (!path.startsWith(`${prefix}/`)) return false;
    return options.recursive || !path.slice(prefix.length + 1).includes("/");
  }

  async #fileEntry(file: GitHubWorkspaceStoreFile, resolveSymlinks = true): Promise<WorkspaceEntry> {
    return {
      digest: file.gitSha,
      mediaType: file.mediaType,
      metadata: resolveSymlinks ? await this.#fileMetadata(file) : file.metadata,
      path: file.path,
      size: file.size,
      type: "file",
    };
  }

  #directoryExists(path: string): boolean {
    return this.#publicDescendants(path).length > 0;
  }

  #publicDescendants(path: string): string[] {
    return [...this.#files.keys()].filter(
      (key) => !isReservedWorkspacePath(key) && key.startsWith(`${path}/`),
    );
  }

  #metaPath(key: string): string {
    const normalized = normalizeSafeWorkspacePath(key.endsWith(".json") ? key : `${key}.json`, {
      allowReserved: true,
    });
    return normalizeSafeWorkspacePath(`.vitehub/meta/${normalized}`, { allowReserved: true });
  }

  #toRemoteFiles(): Map<string, GitHubTreeEntry> {
    return new Map(
      [...this.#files.values()].map((file) => [
        file.path,
        {
          mode: gitHubFileMode(file.metadata),
          path: joinGitPath(this.#root, file.path),
          sha: file.gitSha,
          size: file.size,
        },
      ]),
    );
  }

  async #toRemoteMetadataFiles(): Promise<Map<string, GitHubTreeEntry>> {
    const entries: Array<readonly [string, GitHubTreeEntry] | undefined> = await Promise.all([...this.#files.values()].map(async file => {
        const bytes = fileAttributesBytes(file);
        if (!bytes) return undefined;
        return [fileMetadataPath(file.path), {
          mode: "100644",
          path: joinGitPath(this.#root, fileMetadataPath(file.path)),
          sha: await gitBlobSha(bytes),
          size: bytes.byteLength,
        }] as const;
      }));
    return new Map(entries.filter((entry): entry is readonly [string, GitHubTreeEntry] => entry !== undefined));
  }
}

export function createGitHubWorkspaceStore(
  options: GitHubWorkspaceStoreOptions,
  workspaceName: string,
): WorkspaceStore {
  return new GitHubWorkspaceStore(options, workspaceName);
}
