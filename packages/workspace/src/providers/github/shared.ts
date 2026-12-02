import type { Forge, ForgeFileChange, ForgeFileMode, GitHubProvider } from "@vite-hub/forge";
import { abortable } from "@vite-hub/internal/abort";
import { forgeEnv, forgeErrorStatus, forgeImportError, readForgeEnv } from "@vite-hub/internal/forge";
import { getActiveCloudflareBinding } from "@vite-hub/internal/runtime/cloudflare-env";

import { workspaceConflict, workspaceError } from "../../core/errors.ts";
import { createGitHubReadMemory, fetchGitHubRead, fromBase64, githubKVKey, hasWorkspaceKV, readWorkspaceKV, toBase64, writeWorkspaceKV } from "./cache.ts";
import { readTarGz } from "./tar.ts";

import type { GitHubReadMemory } from "./cache.ts";
import { workspaceErrorDiagnostics } from "../../error-diagnostics.ts";
import { contentToBytes, normalizeSafeWorkspacePath, normalizeWorkspacePath } from "../../core/path.ts";

import type { GitHubWorkspaceOption, GitHubWorkspaceRefs, WorkspaceAuthor } from "../../core/types.ts";

export interface GitHubWorkspaceOptions {
  branch?: GitHubWorkspaceOption;
  refs?: GitHubWorkspaceRefs;
  repo?: GitHubWorkspaceOption;
  root?: GitHubWorkspaceOption;
  token?: GitHubWorkspaceOption;
}

export type { GitHubProvider };
type GitHubRepoRef = Parameters<GitHubProvider["repos"]["get"]>[0];
export type GitFileMode = ForgeFileMode;

/** One file of the remote tree. `path` is from the repository root. */
export interface GitHubTreeEntry {
  mode: GitFileMode;
  path: string;
  sha: string;
  size?: number;
}

export interface GitHubBranchState {
  branchExists: boolean;
  files: Map<string, GitHubTreeEntry>;
  refSha: string;
}

export interface GitHubFileUpdate {
  bytes: Uint8Array;
  fullPath: string;
  mode: GitFileMode;
}

/** One GitHub repository and the Forge provider that reaches it. */
export interface GitHubRepository {
  /** `owner/repo`, for messages. */
  name: string;
  /** Key pending blob reads by repository and credentials. */
  blobReadKey: (sha: string) => string;
  provider: () => Promise<GitHubProvider>;
  ref: (provider: GitHubProvider) => GitHubRepoRef;
}

export interface GitHubWorkspaceStoreTarget {
  provider: "github";
  branch: string;
  /** The `database` option, when the Store has one. */
  database?: unknown;
  repository: string;
}

const githubReadAttempts = 3;

function retryDelay(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.min(seconds * 1_000, 2_000);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.min(Math.max(date - Date.now(), 0), 2_000);
  }
  return 100 * 2 ** attempt;
}

async function waitForRetry(delay: number, signal?: AbortSignal | null) {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const aborted = () => {
      clearTimeout(timeout);
      reject(signal?.reason || new DOMException("The operation was aborted.", "AbortError"));
    };
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", aborted);
      resolve();
    }, delay);
    signal?.addEventListener("abort", aborted, { once: true });
  });
}

/**
 * `fetch` that retries reads after a network error, a 429 or a 5xx response, and reuses answers that did not change
 * (`cache.ts`). The Forge provider sends every request through it.
 */
export async function requestGitHub(input: string | URL | Request, init: RequestInit = {}, memory: GitHubReadMemory = createGitHubReadMemory()): Promise<Response> {
  return await fetchGitHubRead(memory, input, init, async request => await sendGitHub(input, request));
}

async function sendGitHub(input: string | URL | Request, init: RequestInit): Promise<Response> {
  const method = (init.method || "GET").toUpperCase();
  const retryable = method === "GET" || method === "HEAD";
  for (let attempt = 0; ; attempt++) {
    init.signal?.throwIfAborted();
    let response: Response;
    try {
      response = await fetch(input, init);
    }
    catch (error) {
      if (!retryable || init.signal?.aborted || attempt + 1 >= githubReadAttempts) throw error;
      await waitForRetry(100 * 2 ** attempt, init.signal);
      continue;
    }
    if (!retryable || (response.status !== 429 && response.status < 500) || attempt + 1 >= githubReadAttempts) return response;
    await response.body?.cancel().catch(() => undefined);
    await waitForRetry(retryDelay(response, attempt), init.signal);
  }
}

/** `@vite-hub/forge`, an optional peer. A GitHub Workspace loads it on its first request. */
export async function loadForge(): Promise<typeof import("@vite-hub/forge")> {
  // The import stays in the try, so esbuild leaves it for run time when the app did not install Forge.
  try {
    return await import("@vite-hub/forge");
  }
  catch (error) {
    throw forgeImportError(error, "A GitHub Workspace");
  }
}

/** How the Store signs in to GitHub: a token, or a GitHub App installation with its own rate limit. */
export type GitHubCredential = { token: string } | { app: () => Promise<Forge<"github">> };

/**
 * A lazy connection: the repository name is checked on the first request. A GitHub App credential mints an
 * installation token for the repository, keeps it until a minute before it expires, then mints the next one.
 */
export function connectGitHubRepository(repository: string, credential: string | GitHubCredential): GitHubRepository {
  const signIn = typeof credential === "string" ? { token: credential } : credential;
  let provider: { token: string; provider: Promise<GitHubProvider> } | undefined;
  // The answers of this connection. A new Store starts with none; the shared KV store outlives it.
  const memory = createGitHubReadMemory();
  const fetch = async (input: string | URL | Request, init?: RequestInit) => await requestGitHub(input, init, memory);
  const token = async (): Promise<string> => {
    if ("token" in signIn) return signIn.token;
    const [error, minted] = await (await signIn.app()).token({ repository });
    if (error) throw workspaceError(`[vitehub] GitHub workspace could not get a GitHub App token for ${repository}: ${error.message}`, { cause: error });
    return minted.token;
  };
  return {
    name: repository,
    blobReadKey: (sha) => JSON.stringify([repository, "token" in signIn ? signIn.token : "app", sha]),
    provider: async () => {
      splitGitHubRepository(repository);
      const current = await token();
      if (provider?.token !== current) {
        // Workspace owns conditional reads and immutable KV entries; do not add a second validator layer.
        const next = { token: current, provider: loadForge().then(async ({ forgeProvider }) => await forgeProvider({ fetch, forge: "github", token: current, userAgent: "vitehub-workspace", conditionalRequests: false })) };
        // A failed load lets the next request try again.
        next.provider.catch(() => {
          if (provider === next) provider = undefined;
        });
        provider = next;
      }
      return await provider.provider;
    },
    ref: (client) => {
      const { owner, repo } = splitGitHubRepository(repository);
      return { forge: client.forge, instance: client.instance, name: repo, owner };
    },
  };
}

/**
 * Run one Forge call. A failed request becomes a Workspace error that keeps the Forge error as its cause.
 * With `response`, a `TypeError` from the Forge response mapping becomes a malformed `response` error.
 */
export async function githubRequest<T>(
  repository: GitHubRepository,
  run: (provider: GitHubProvider, repo: GitHubRepoRef) => Promise<T>,
  response?: string,
): Promise<T> {
  const provider = await repository.provider();
  try {
    return await run(provider, repository.ref(provider));
  }
  catch (error) {
    const status = forgeErrorStatus(error);
    if (status === undefined && response && error instanceof TypeError) {
      throw workspaceError(`[vitehub] GitHub workspace returned a malformed ${response} response.`, { cause: error });
    }
    if (status === undefined) throw error;
    throw workspaceError(`[vitehub] GitHub workspace request failed for ${repository.name}: ${status} ${error instanceof Error ? error.message : ""}`.trim(), { cause: error });
  }
}

/** The HTTP status of the GitHub request behind a Workspace error. */
export function githubRequestStatus(error: unknown): number | undefined {
  return forgeErrorStatus(error) ?? (error instanceof Error ? forgeErrorStatus(error.cause) : undefined);
}

export function githubBranchMovedConflict(input: {
  actualHead?: string;
  branch: string;
  expectedHead: string;
  repository: string;
}): ReturnType<typeof workspaceConflict> {
  return workspaceConflict(
    `[vitehub] GitHub Workspace Store conflict for ${input.repository}@${input.branch}: the branch moved after this Workspace Store loaded. Rebase from the current branch head and retry.`,
    {
      details: {
        actualHead: input.actualHead,
        branch: input.branch,
        expectedHead: input.expectedHead,
        repository: input.repository,
      },
    },
  );
}

export function resolveGitHubOption(value: GitHubWorkspaceOption | undefined): string | undefined {
  const resolved = typeof value === "function" ? value() : value;
  return typeof resolved === "string" ? resolved.trim() || undefined : resolved;
}

function isMaskedGitHubTokenOption(value: string): boolean {
  return value === "********" || value === "<redacted>" || value === "[redacted]";
}

/** The first location value that is set, from the active Cloudflare bindings and then from `env`. */
function readLocationEnv(name: string, env: Record<string, string | undefined>): string | undefined {
  const binding = getActiveCloudflareBinding<unknown>(name);
  if (typeof binding === "string" && binding.trim()) return binding.trim();
  return env[name]?.trim() || undefined;
}

/**
 * The GitHub App of the Server Env, when `VITEHUB_GITHUB_APP_ID` is set: its installation tokens have a rate limit of
 * their own, apart from the personal tokens of the people who share an account. Read from the active Cloudflare bindings,
 * then from `env`. `useForge()` picks the installation of the repository owner, as `VITEHUB_GITHUB_APP_INSTALLATIONS` and
 * `VITEHUB_GITHUB_APP_OWNER` set it.
 */
export function readGitHubEnvApp(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): (() => Promise<Forge<"github">>) | undefined {
  const lookup = (name: string): unknown => getActiveCloudflareBinding<unknown>(name) ?? env[name];
  if (!readForgeEnv(forgeEnv.github.appId, lookup)) return undefined;
  let forge: Promise<Forge<"github">> | undefined;
  // One Forge per Store, so its installation tokens stay cached between requests.
  return () => forge ??= loadForge().then(({ useForge }) => useForge({ env: lookup, baseUrl: "https://api.github.com", fetch: requestGitHub, userAgent: "vitehub-workspace" }));
}

/** The Server Env GitHub token: `VITEHUB_GITHUB_TOKEN`, then `FORGES_GITHUB_TOKEN`, from the active Cloudflare bindings and then from `env`. */
export function readGitHubEnvToken(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string | undefined {
  const binding = readForgeEnv(forgeEnv.github.token, name => getActiveCloudflareBinding<unknown>(name));
  if (binding && !isMaskedGitHubTokenOption(binding)) return binding;
  return readForgeEnv(forgeEnv.github.token, env);
}

export function requireGitHubOption(
  label: string,
  value: string | undefined,
): string {
  if (!value) {
    throw workspaceErrorDiagnostics.WORKSPACE_R0072({
      message: `[vitehub] GitHub workspace store requires ${label}.${label === "a token" ? " Set VITEHUB_GITHUB_TOKEN, the token option, or a GitHub App with VITEHUB_GITHUB_APP_ID and VITEHUB_GITHUB_PRIVATE_KEY." : label === "a repository" ? " Set the repo option or VITEHUB_WORKSPACE_GITHUB_REPOSITORY." : ""}`,
    });
  }
  return value;
}

export function splitGitHubRepository(
  repository: string,
): { owner: string; repo: string } {
  const parts = repository.split("/");
  const owner = parts[0];
  const repo = parts[1];
  if (
    parts.length !== 2
    || !owner || /[^A-Za-z0-9-]/.test(owner)
    || !repo || /[^A-Za-z0-9_.-]/.test(repo) || repo === "." || repo === ".."
  ) {
    throw workspaceError(
      "[vitehub] GitHub workspace store requires a repository in owner/repo format.",
    );
  }
  return { owner: owner, repo: repo };
}

export function joinGitPath(...parts: string[]): string {
  return parts.join("/").replaceAll("\\", "/").split("/").filter(Boolean).join("/");
}

export function resolveGitHubWorkspaceRoot(root: string, workspaceName: string): string {
  return normalizeSafeWorkspacePath(joinGitPath(root.replaceAll("<workspace>", workspaceName)), {
    allowEmpty: true,
    allowReserved: true,
  });
}

function workspacePathFromGitPath(path: string, root: string): string | undefined {
  const normalized = joinGitPath(path);
  const normalizedRoot = joinGitPath(root);
  if (!normalizedRoot) return normalizeWorkspacePath(normalized);
  if (!normalized.startsWith(`${normalizedRoot}/`)) return undefined;
  return normalizeWorkspacePath(normalized.slice(normalizedRoot.length + 1));
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The Git blob sha of `bytes`. Workspace digests are Git blob shas, so local writes compare with the remote tree. */
export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const prefix = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
  const input = new Uint8Array(prefix.byteLength + bytes.byteLength);
  input.set(prefix);
  input.set(bytes, prefix.byteLength);
  return toHex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", input)));
}

export function gitFileMode(value: unknown): GitFileMode {
  return value === "120000" || value === "100755" ? value : "100644";
}

/** Fails when a GitHub store sets the renamed `repository` key, which the store would not read. */
export function assertNoGitHubRepositoryKey(options: object): void {
  if (Object.hasOwn(options, "repository")) throw workspaceErrorDiagnostics.WORKSPACE_RENAMED_STORE_REPOSITORY_KEY();
}

export function resolveGitHubRepositoryOption(
  options: GitHubWorkspaceOptions,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string | undefined {
  return (
    resolveGitHubOption(options.repo) ||
    readLocationEnv("VITEHUB_WORKSPACE_GITHUB_REPOSITORY", env)
  );
}

export function resolveGitHubBranchOption(
  options: GitHubWorkspaceOptions,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string {
  return (
    resolveGitHubOption(options.branch) ||
    readLocationEnv("VITEHUB_WORKSPACE_GITHUB_BRANCH", env) ||
    "main"
  );
}

export function resolveGitHubRootOption(
  options: GitHubWorkspaceOptions,
  workspaceName: string,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string {
  // An empty string is the repository root, so it is a value and not a missing option. A blank callback is missing.
  const root = options.root === ""
    ? ""
    : resolveGitHubOption(options.root) ||
      readLocationEnv("VITEHUB_WORKSPACE_GITHUB_ROOT", env) ||
      ".vitehub/workspaces/<workspace>";
  return resolveGitHubWorkspaceRoot(root, workspaceName);
}

/** The branch names for the history refs `published` and `draft`, or undefined when there are none. */
export function resolveGitHubRefsOption(options: GitHubWorkspaceOptions): GitHubWorkspaceRefs | undefined {
  const refs = options.refs;
  if (!refs) return undefined;
  const published = refs.published?.trim() || undefined;
  const draft = refs.draft?.trim() || undefined;
  if (published && published === draft) {
    throw workspaceError(`[vitehub] GitHub workspace store refs.published and refs.draft name the same branch: ${published}.`);
  }
  return published || draft ? { ...(published ? { published } : {}), ...(draft ? { draft } : {}) } : undefined;
}

/**
 * How the Store signs in: the `token` option, else a GitHub App from `VITEHUB_GITHUB_APP_ID`, else
 * `VITEHUB_GITHUB_TOKEN`. The App comes before the env token, the same order as `useForge()`.
 */
export function resolveGitHubCredential(
  options: GitHubWorkspaceOptions,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): GitHubCredential {
  const token = resolveGitHubOption(options.token);
  if (token && !isMaskedGitHubTokenOption(token)) return { token };
  const app = readGitHubEnvApp(env);
  if (app) return { app };
  return { token: requireGitHubOption("a token", readGitHubEnvToken(env)) };
}

export function resolveGitHubTokenOption(
  options: GitHubWorkspaceOptions,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string | undefined {
  const token = resolveGitHubOption(options.token);
  if (token && !isMaskedGitHubTokenOption(token)) return token;
  return readGitHubEnvToken(env);
}

const githubBlobs = new Map<string, Uint8Array>();
const githubBlobReads = new Map<string, Promise<Uint8Array>>();
const githubBlobByteLimit = 32 * 1024 * 1024;
const githubBlobFileLimit = 4 * 1024 * 1024;
let githubBlobBytes = 0;

/** Keep the bytes of a blob, the oldest out first. Different request scopes can finish the same blob; it counts once. */
function rememberGitHubBlob(sha: string, bytes: Uint8Array): void {
  if (bytes.byteLength > githubBlobFileLimit || githubBlobs.has(sha)) return;
  for (const [oldestSha, oldest] of githubBlobs) {
    if (githubBlobBytes + bytes.byteLength <= githubBlobByteLimit) break;
    githubBlobs.delete(oldestSha);
    githubBlobBytes -= oldest.byteLength;
  }
  githubBlobs.set(sha, bytes);
  githubBlobBytes += bytes.byteLength;
}

/** The bytes of one remote file. A symlink is read by its blob, so the bytes are the link target and not the file it points at. */
export async function readGitHubFile(
  repository: GitHubRepository,
  entry: Pick<GitHubTreeEntry, "mode" | "path" | "sha">,
  ref: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const cached = githubBlobs.get(entry.sha);
  if (cached) return cached.slice();

  const readKey = repository.blobReadKey(entry.sha);
  let read = githubBlobReads.get(readKey);
  if (!read) {
    read = githubRequest(repository, async (provider, repo) => {
      // GitHub's Contents API truncates large files. Blob shas identify immutable bytes across repositories.
      const { forgeBlob } = await loadForge();
      return await forgeBlob(provider, repo, entry.sha);
    }).then(async bytes => {
      if (await gitBlobSha(bytes) !== entry.sha) {
        throw workspaceError("[vitehub] GitHub workspace returned a malformed blob response.");
      }
      rememberGitHubBlob(entry.sha, bytes);
      return bytes;
    }).finally(() => {
      githubBlobReads.delete(readKey);
    });
    githubBlobReads.set(readKey, read);
  }
  // Cancellation stops this caller's wait, not a download shared with other readers.
  return (await abortable(signal, "The GitHub read was aborted.", () => read)).slice();
}

/** The last archive that each repository connection read, by commit. */
const lastArchives = new WeakMap<GitHubRepository, { ref: string; bytes: Promise<Uint8Array> }>();

/**
 * The gzipped tarball of `ref`. The archive of a commit sha never changes, so the last one stays in memory and goes to
 * the shared KV store, where another server instance reads it without a request.
 */
export async function readGitHubArchive(repository: GitHubRepository, ref: string, signal?: AbortSignal): Promise<Uint8Array> {
  const pinned = /^[0-9a-f]{40}$/i.test(ref);
  const last = lastArchives.get(repository);
  if (pinned && last?.ref === ref) return (await abortable(signal, "The GitHub read was aborted.", () => last.bytes)).slice();
  const read = (async () => {
    const kvKey = pinned && hasWorkspaceKV() ? await githubKVKey(repository.name, `archive:${ref}`) : undefined;
    const stored = kvKey ? await readWorkspaceKV<string>(kvKey) : undefined;
    if (stored) return fromBase64(stored);
    const bytes = await githubRequest(repository, async (provider, repo) => {
      const { forgeArchive } = await loadForge();
      const stream = await forgeArchive(provider, repo, { ref, signal });
      return new Uint8Array(await new Response(stream).arrayBuffer());
    });
    if (kvKey && bytes.byteLength <= maxArchiveKVBytes) await writeWorkspaceKV(kvKey, toBase64(bytes));
    return bytes;
  })();
  if (pinned) {
    const entry = { ref, bytes: read };
    lastArchives.set(repository, entry);
    read.catch(() => {
      if (lastArchives.get(repository) === entry) lastArchives.delete(repository);
    });
  }
  return (await abortable(signal, "The GitHub read was aborted.", () => read)).slice();
}

/** The largest archive that goes to KV, before base64. */
const maxArchiveKVBytes = 8 * 1024 * 1024;

/** Above this many blobs that are not in memory, one archive costs less than a request per blob. */
const archiveReadThreshold = 8;

/**
 * Keep the bytes of many files of one commit in memory, so the next `readGitHubFile()` of each needs no request. Few
 * files are read one by one. Many files come from one archive of the commit. A file whose archive bytes do not match its
 * blob sha, such as a symlink, is left for `readGitHubFile()`.
 */
export async function preloadGitHubFiles(
  repository: GitHubRepository,
  commit: string,
  entries: ReadonlyArray<Pick<GitHubTreeEntry, "mode" | "path" | "sha">>,
  signal?: AbortSignal,
): Promise<void> {
  const missing = entries.filter(entry => !githubBlobs.has(entry.sha) && entry.mode !== "120000");
  if (missing.length <= archiveReadThreshold) return;
  const wanted = new Map(missing.map(entry => [entry.path, entry]));
  for (const file of readTarGz(await readGitHubArchive(repository, commit, signal))) {
    const entry = wanted.get(file.path);
    if (entry && await gitBlobSha(file.content) === entry.sha) rememberGitHubBlob(entry.sha, file.content);
  }
}

/** The files and symlinks of the tree at `ref`, by their Workspace path under `root`. */
export async function readGitHubTree(
  repository: GitHubRepository,
  ref: string,
  root: string,
): Promise<Map<string, GitHubTreeEntry>> {
  return await githubRequest(repository, async (provider, repo) => {
    const tree = provider.contents.tree(repo, { recursive: true, ref });
    const files = new Map<string, GitHubTreeEntry>();
    for await (const entry of tree) {
      if (entry.type !== "file" && entry.type !== "symlink") continue;
      if (!entry.sha) throw workspaceError("[vitehub] GitHub workspace returned a malformed tree response.");
      const path = workspacePathFromGitPath(entry.path, root);
      if (path) files.set(path, { mode: gitFileMode(entry.mode), path: entry.path, sha: entry.sha, size: entry.size });
    }
    if (tree.warnings.some(warning => warning.code === "tree_truncated")) {
      throw workspaceError(
        "[vitehub] GitHub workspace store could not compare the remote tree because GitHub returned a truncated tree.",
      );
    }
    return files;
  }, "tree");
}

function isMissingRef(error: unknown): boolean {
  const status = githubRequestStatus(error);
  return status === 404 || status === 422;
}

/** The head of `branch` right now, or null when it does not exist. */
export async function readCurrentHead(repository: GitHubRepository, branch: string): Promise<string | null> {
  try {
    return await githubRequest(repository, async (provider, repo) => await provider.contents.resolveRef(repo, `heads/${branch}`), "commit") || null
  }
  catch (error) {
    if (isMissingRef(error)) return null
    throw error
  }
}

/**
 * The head of `branch` and the files under `root`. When `branch` does not exist yet, they come from `fork` if it
 * exists, else from the default branch, and `branchExists` is false.
 */
export async function readGitHubBranchState(input: {
  branch: string;
  /** A commit sha to start a missing branch from, instead of `fork` or the default branch. */
  from?: string;
  fork?: string;
  repository: GitHubRepository;
  root: string;
}): Promise<GitHubBranchState> {
  const resolve = async (branch: string) => {
    const sha = await githubRequest(input.repository, async (provider, repo) => await provider.contents.resolveRef(repo, `heads/${branch}`), "commit");
    if (!sha) throw workspaceError("[vitehub] GitHub workspace returned a malformed commit response.");
    return sha;
  };
  let branchExists = true;
  let refSha: string;
  try {
    refSha = await resolve(input.branch);
  }
  catch (error) {
    if (!isMissingRef(error)) throw error;
    branchExists = false;
    const forked = input.from ?? (input.fork ? await readCurrentHead(input.repository, input.fork) : null);
    if (forked) refSha = forked;
    else {
      const repository = await githubRequest(input.repository, async (provider, repo) => await provider.repos.get(repo), "repository");
      if (!repository.defaultBranch) throw workspaceError("[vitehub] GitHub workspace returned a malformed repository response.");
      refSha = await resolve(repository.defaultBranch);
    }
  }
  return {
    branchExists,
    files: await readGitHubTree(input.repository, refSha, input.root),
    refSha,
  };
}

/**
 * Write and delete files in one commit on `branch`, and return the commit sha.
 * A branch that does not exist yet is created from `parentSha`.
 * Rejects with a Workspace conflict when the branch no longer points at `parentSha`.
 */
export async function commitGitHubChanges(input: {
  branch: string;
  branchExists: boolean;
  deletePaths: string[];
  files: GitHubFileUpdate[];
  message: string;
  parentSha: string;
  /** Remote modes, so a write that changes or keeps a mode other than `100644` sends it. */
  remoteModes?: ReadonlyMap<string, GitFileMode>;
  repository: GitHubRepository;
  /** The Git author. Without it, the account of the token is the author. */
  author?: WorkspaceAuthor;
}): Promise<string> {
  // A change without a mode goes through `commitFiles()`, which cannot set a mode.
  // Send modes only when one write needs a mode other than `100644`.
  const needsModes = input.files.some(file => file.mode !== "100644" || (input.remoteModes?.get(file.fullPath) ?? "100644") !== "100644");
  const changes: ForgeFileChange[] = [
    ...input.files.map(file => ({ content: file.bytes, path: file.fullPath, ...(needsModes ? { mode: file.mode } : {}) })),
    ...input.deletePaths.map(path => ({ content: null, path })),
  ];
  const { BranchMovedError, forgeCommitFiles } = await loadForge();
  try {
    return await githubRequest(input.repository, async (provider, repo) => await forgeCommitFiles(provider, repo, {
      branch: input.branch,
      changes,
      message: input.message,
      ...(input.author ? { author: input.author } : {}),
      ...(input.branchExists ? { expectedHead: input.parentSha } : { createFrom: input.parentSha }),
    }));
  }
  catch (error) {
    if (error instanceof BranchMovedError || (error instanceof Error && error.cause instanceof BranchMovedError)) {
      throw githubBranchMovedConflict({
        branch: input.branch,
        expectedHead: input.parentSha,
        repository: input.repository.name,
      });
    }
    throw error;
  }
}

export function createGitHubFileUpdate(
  path: string,
  root: string,
  content: string | Uint8Array,
  mode: GitFileMode = "100644",
): GitHubFileUpdate {
  return {
    bytes: contentToBytes(content),
    fullPath: joinGitPath(root, path),
    mode,
  };
}
