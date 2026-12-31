import { isExcludedSandboxPath, listCommandFiles, normalizeExcludedSandboxPaths, statCommandFile } from "./internal/file-listing.ts";
import { mapWithLimit } from "@vite-hub/internal/concurrency";
import { randomBytes, randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { ExecutionAuthority } from "@vite-hub/runtime";

import type { SandboxFileEntry, SandboxRuntime } from "./index.ts";
import {
  collectProcessOutput,
  openRemoteSandbox,
  remoteSandboxPlan,
  resolveRemoteEnvironment,
} from "./internal/remote.ts";
import type { RuntimeProcess, RuntimeSession } from "./internal/session.ts";
import { shellQuote } from "@vite-hub/internal/shell-quote";
import { markBuiltInSandboxRuntime } from "./internal/runtime.ts";
import { abortable, killOnAbort } from "./internal/abortable.ts";
import { sandboxErrorDiagnostics } from "./error-diagnostics.ts"
import { credentialPlaceholder, type SandboxCredential, type SandboxNetworkPolicy, type SandboxSettings } from "./internal/network-policy.ts";
import type { SandboxRuntimeInput } from "./index.ts";

export type VercelSandboxSource =
  | { depth?: number; revision?: string; type: "git"; url: string }
  | { password: string; username: string; depth?: number; revision?: string; type: "git"; url: string }
  | { snapshotId: string; type: "snapshot" }
  | { type: "tarball"; url: string };

export type VercelSandboxNetworkPolicy =
  | "allow-all"
  | "deny-all"
  | {
      allow?: readonly string[] | Readonly<Record<string, readonly unknown[]>>;
      subnets?: { allow?: readonly string[]; deny?: readonly string[] };
    };

export interface VercelSandboxOptions extends Omit<SandboxSettings, "networkPolicy"> {
  create?: (options: VercelSandboxCreateOptions) => Promise<VercelSandboxInstance>;
  networkPolicy?: VercelSandboxNetworkPolicy;
  ports?: readonly number[];
  projectId?: string;
  runtime?: "node22" | "node24" | (string & {});
  source?: VercelSandboxSource;
  teamId?: string;
  timeout?: number;
  token?: string;
}

export interface VercelSandboxCreateOptions {
  /** With a name, `create` returns the Sandbox with that name when it exists, as `Sandbox.getOrCreate()` does. */
  name?: string;
  networkPolicy?: VercelSandboxNetworkPolicy;
  ports?: readonly number[];
  persistent?: boolean;
  projectId?: string;
  resources?: { vcpus?: number };
  /** Vercel takes the runtime from the snapshot for a snapshot source, so ViteHub omits it then. */
  runtime?: string;
  signal?: AbortSignal;
  source?: VercelSandboxSource;
  teamId?: string;
  timeout?: number;
  token?: string;
}

const vercelSignalNames = ["SIGHUP", "SIGINT", "SIGQUIT", "SIGKILL", "SIGTERM", "SIGCONT", "SIGSTOP"] as const;

export type VercelSandboxSignal = typeof vercelSignalNames[number] | number;

export interface VercelSandboxCommand {
  closeStdin(options?: { abortSignal?: AbortSignal }): Promise<void>;
  kill(signal?: VercelSandboxSignal): Promise<void>;
  logs(options?: { signal?: AbortSignal }): AsyncIterable<{ data: string; stream: "stderr" | "stdout" }>;
  stderr(options?: { signal?: AbortSignal }): Promise<string>;
  stdout(options?: { signal?: AbortSignal }): Promise<string>;
  wait(options?: { signal?: AbortSignal }): Promise<{ exitCode: number }>;
  writeStdin(data: Uint8Array, options?: { abortSignal?: AbortSignal }): Promise<void>;
}

export interface VercelSandboxInstance {
  delete?(options?: { signal?: AbortSignal }): Promise<void>;
  domain(port: number): string;
  snapshot?(options?: { expiration?: number; signal?: AbortSignal }): Promise<{ snapshotId: string }>;
  extendTimeout?(milliseconds: number, options?: { signal?: AbortSignal }): Promise<unknown>;
  updateNetworkPolicy?(networkPolicy: VercelSandboxNetworkPolicy, options?: { signal?: AbortSignal }): Promise<unknown>;
  fs?: {
    access?(path: string, options?: { signal?: AbortSignal }): Promise<void>;
    exists?(path: string, options?: { signal?: AbortSignal }): Promise<boolean>;
    lstat?(path: string, options?: { signal?: AbortSignal }): Promise<VercelFileStat>;
    mkdir(path: string, options?: { recursive?: boolean; signal?: AbortSignal }): Promise<unknown>;
    readFile(path: string, options?: { signal?: AbortSignal }): Promise<Uint8Array>;
    readdir(path: string, options?: { signal?: AbortSignal }): Promise<string[]>;
    rename(source: string, destination: string, options?: { signal?: AbortSignal }): Promise<void>;
    rm(path: string, options?: { force?: boolean; recursive?: boolean; signal?: AbortSignal }): Promise<void>;
    stat(path: string, options?: { signal?: AbortSignal }): Promise<VercelFileStat>;
    writeFile(path: string, contents: Uint8Array, options?: { signal?: AbortSignal }): Promise<void>;
  };
  mkDir(path: string, options?: { signal?: AbortSignal }): Promise<void>;
  readFileToBuffer(options: { path: string }, request?: { signal?: AbortSignal }): Promise<Uint8Array | null>;
  runCommand(options: {
    args?: readonly string[];
    cmd: string;
    cwd?: string;
    detached?: boolean;
    env?: Record<string, string>;
    signal?: AbortSignal;
    stdin?: boolean;
  }): Promise<VercelSandboxCommand>;
  stop?(options?: { blocking?: boolean; signal?: AbortSignal }): Promise<unknown>;
  writeFiles(
    files: readonly { content: Uint8Array; path: string }[],
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  [Symbol.asyncDispose]?(): Promise<void>;
}

export interface VercelFileStat {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
  size: number;
}

export function createVercelRuntime(options: VercelSandboxOptions = {}): SandboxRuntime {
  const runtime = options.source?.type === "snapshot" ? options.runtime : options.runtime ?? "node24";
  const credentials = Object.entries(options.credentials ?? {});
  if (credentials.length && options.networkPolicy === "deny-all")
    throw sandboxErrorDiagnostics.SANDBOX_NETWORK_POLICY_INVALID({ problem: "Credentials need a network. Set networkPolicy to \"allow-all\" or { allow: [...] }." });
  checkCredentialHosts(credentials, options.networkPolicy);
  const vcpus = vercelVcpus(options.cpu, options.memory);
  const executionAuthority = { ...vercelExecutionAuthority(options.networkPolicy), ...(credentials.length ? { credentials: "provisioned" as const } : {}) };
  return markBuiltInSandboxRuntime({
    name: "vercel",
    async prepare(input) {
      return remoteSandboxPlan(input, { executionAuthority, runtime: "vercel" });
    },
    async open(input, openOptions) {
      const snapshot = options.source?.type === "snapshot";
      const resume = Boolean(openOptions.resume && openOptions.id);
      const workspace = options.source && !snapshot ? "/vercel/sandbox" : "/workspace";
      const env = await resolveRemoteEnvironment(input, { workspace });
      const brokered = await brokerCredentials(input, credentials, env);
      const networkPolicy = keepCredentialRules(options.networkPolicy, brokered, false);
      const create = options.create ?? await loadVercelSandbox();
      const instance = await create({
        ...(runtime ? { runtime } : {}),
        ...(resume ? { name: openOptions.id } : {}),
        persistent: resume,
        signal: openOptions?.signal,
        timeout: options.timeout ?? 300_000,
        ...(vcpus ? { resources: { vcpus } } : {}),
        ...(options.ports ? { ports: options.ports } : {}),
        ...(options.source ? { source: options.source } : {}),
        ...(networkPolicy ? { networkPolicy } : {}),
        ...(options.token ? { token: options.token } : {}),
        ...(options.teamId ? { teamId: options.teamId } : {}),
        ...(options.projectId ? { projectId: options.projectId } : {}),
      });
      if (resume && networkPolicy && instance.updateNetworkPolicy) await instance.updateNetworkPolicy(networkPolicy, { signal: openOptions.signal });
      const runtimeSession = createVercelSession(
        openOptions?.id ?? `vitehub-${randomUUID()}`,
        instance,
        env,
        options.ports,
        workspace,
        brokered,
        resume,
      );
      return await openRemoteSandbox(input, runtimeSession, {
        executionAuthority: openOptions.executionAuthority,
        initialize: openOptions?.initialize,
        runtime: "vercel",
        workspace,
        preserveHome: resume || snapshot,
        preserveWorkspace: Boolean(options.source) || (resume && !input.checkout),
        resume,
        signal: openOptions?.signal,
      }, env);
    },
  });
}

const vercelMemoryPerVcpu = 2048;

function vercelVcpus(cpu: number | undefined, memory: number | undefined): number | undefined {
  if (cpu === undefined && memory === undefined) return undefined;
  const needed = Math.max(Math.ceil(cpu ?? 0), Math.ceil((memory ?? 0) / vercelMemoryPerVcpu), 1);
  return needed === 1 ? 1 : needed + (needed % 2);
}

type VercelNetworkRule = {
  match: { headers: { key: { exact: string }; value: { exact: string } }[] };
  transform: { headers: Record<string, string> }[];
};

function credentialRules(domain: string, placeholder: string, value: string): VercelNetworkRule[] {
  const forms: [string, string][] = [["authorization", "Bearer "], ["authorization", "token "], ["authorization", ""], ["x-api-key", ""]];
  return forms.map(([header, prefix]) => ({
    match: { headers: [{ key: { exact: header }, value: { exact: `${prefix}${placeholder}` } }] },
    transform: [{ headers: { [header]: `${prefix}${value}`, Host: domain } }],
  }));
}

function credentialHost(host: string, name: string): string {
  const normalized = host.trim().toLowerCase();
  const [domain, port] = normalized.split(":");
  if (!domain || (port !== undefined && port !== "443"))
    throw sandboxErrorDiagnostics.SANDBOX_NETWORK_POLICY_INVALID({ problem: `Vercel credential ${name} host ${JSON.stringify(host)} must be a host name on port 443.` });
  if (domain.includes("*"))
    throw sandboxErrorDiagnostics.SANDBOX_NETWORK_POLICY_INVALID({ problem: `Vercel credential ${name} host ${JSON.stringify(host)} has a wildcard. Vercel binds a credential to one HTTP Host, so list each host by its exact name.` });
  return domain;
}

function hostPattern(pattern: string): RegExp {
  if (pattern === "*") return /^.+$/;
  const labels = pattern.toLowerCase().split(".").map((label, index) => label === "*" ? (index === 0 ? "(?:[^.]+\\.)*[^.]+" : "[^.]+") : label.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&"));
  return new RegExp(`^${labels.join("\\.")}$`);
}

function checkCredentialHosts(credentials: readonly [string, SandboxCredential][], networkPolicy: VercelSandboxNetworkPolicy | undefined): void {
  const listed = typeof networkPolicy === "object" && networkPolicy.allow && !Array.isArray(networkPolicy.allow) ? Object.entries(networkPolicy.allow) : [];
  const ruled = listed.filter(([, rules]) => rules.length > 0);
  for (const [name, credential] of credentials) {
    for (const host of credential.hosts) {
      const domain = credentialHost(host, name);
      const rule = ruled.find(([pattern]) => hostPattern(pattern).test(domain));
      if (rule)
        throw sandboxErrorDiagnostics.SANDBOX_NETWORK_POLICY_INVALID({ problem: `Vercel credential ${name} host ${JSON.stringify(host)} also has networkPolicy rules under ${JSON.stringify(rule[0])}. Vercel runs only the first rule that matches, so the credential would change what those rules do. Remove the credential or the rules for this host.` });
    }
  }
}

async function brokerCredentials(
  input: SandboxRuntimeInput,
  credentials: readonly [string, SandboxCredential][],
  env: Record<string, string>,
): Promise<Map<string, VercelNetworkRule[]>> {
  const brokered = new Map<string, VercelNetworkRule[]>();
  for (const [name, credential] of credentials) {
    if (Object.hasOwn(input.plan.env, name))
      throw sandboxErrorDiagnostics.SANDBOX_NETWORK_POLICY_INVALID({ problem: `Credential ${name} is also in the Sandbox env. Declare it in one place.` });
    const value = typeof credential.value === "function" ? await credential.value() : credential.value;
    if (typeof value !== "string" || !value)
      throw sandboxErrorDiagnostics.SANDBOX_NETWORK_POLICY_INVALID({ problem: `Credential ${name} must resolve to a non-empty string.` });
    const placeholder = credentialPlaceholder(name, randomBytes(16).toString("hex"));
    env[name] = placeholder;
    for (const host of credential.hosts) {
      const domain = credentialHost(host, name);
      brokered.set(domain, [...credentialRules(domain, placeholder, value), ...(brokered.get(domain) ?? [])]);
    }
  }
  return brokered;
}

function policyRules(networkPolicy: VercelSandboxNetworkPolicy | undefined) {
  const allow: Record<string, readonly unknown[]> = {};
  const subnets = typeof networkPolicy === "object" ? networkPolicy.subnets : undefined;
  const listed = typeof networkPolicy === "object" ? networkPolicy.allow : undefined;
  if (networkPolicy === undefined || networkPolicy === "allow-all") allow["*"] = [];
  else if (Array.isArray(listed)) for (const host of listed) allow[host] = [];
  else if (listed) Object.assign(allow, listed);
  return { allow, subnets };
}

function keepCredentialRules<T extends VercelSandboxNetworkPolicy | undefined>(networkPolicy: T, brokered: ReadonlyMap<string, VercelNetworkRule[]>, restrict: boolean): T | VercelSandboxNetworkPolicy {
  if (!brokered.size || networkPolicy === "deny-all") return networkPolicy;
  const { allow, subnets } = policyRules(networkPolicy);
  const allowedHosts = Object.keys(allow).map(hostPattern);
  const kept = [...brokered].filter(([domain]) => !restrict || allowedHosts.some(pattern => pattern.test(domain)));
  return kept.length ? { allow: { ...allow, ...Object.fromEntries(kept) }, ...(subnets ? { subnets } : {}) } : networkPolicy;
}

function vercelExecutionAuthority(
  networkPolicy: VercelSandboxNetworkPolicy | undefined,
): ExecutionAuthority {
  const network = networkPolicy === "deny-all"
    ? "none"
    : networkPolicy === undefined || networkPolicy === "allow-all"
      ? "unrestricted"
      : allowsAllNetworkDestinations(networkPolicy)
        ? "unrestricted"
        : hasEffectiveNetworkPolicy(networkPolicy)
          ? "restricted"
          : "unknown";
  return {
    credentials: "unknown",
    environment: "selected",
    filesystem: { access: "read-write", scope: "sandbox" },
    isolation: "microvm",
    network,
    processes: "arbitrary",
  };
}

function allowsAllNetworkDestinations(
  networkPolicy: Exclude<VercelSandboxNetworkPolicy, string>,
): boolean {
  const subnets = ownNetworkPolicyMember(networkPolicy, "subnets");
  if (hasOwnArrayEntries(ownNetworkPolicyMember(subnets, "deny"))) return false;
  const allow = ownNetworkPolicyMember(networkPolicy, "allow");
  return Array.isArray(allow) ? hasOwnArrayValue(allow, "*") : Boolean(allow && Object.hasOwn(allow, "*"));
}

function hasEffectiveNetworkPolicy(
  networkPolicy: Exclude<VercelSandboxNetworkPolicy, string>,
): boolean {
  const allow = ownNetworkPolicyMember(networkPolicy, "allow");
  if (hasOwnArrayEntries(allow)) return true;
  if (allow && !Array.isArray(allow) && Object.keys(allow).length > 0) return true;
  const subnets = ownNetworkPolicyMember(networkPolicy, "subnets");
  return hasOwnArrayEntries(ownNetworkPolicyMember(subnets, "allow")) || hasOwnArrayEntries(ownNetworkPolicyMember(subnets, "deny"));
}

function hasOwnArrayEntries(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) {
    if (Object.hasOwn(value, index)) return true;
  }
  return false;
}

function hasOwnArrayValue<T>(value: readonly T[], expected: T): boolean {
  for (let index = 0; index < value.length; index++) {
    if (Object.hasOwn(value, index) && value[index] === expected) return true;
  }
  return false;
}

function ownNetworkPolicyMember<T extends object, K extends keyof T>(
  value: T | null | undefined,
  key: K,
): T[K] | undefined {
  return value !== null && value !== undefined && Object.hasOwn(value, key) ? value[key] : undefined;
}

export async function loadVercelSandbox(): Promise<NonNullable<VercelSandboxOptions["create"]>> {
  try {
    const { Sandbox } = await import("@vercel/sandbox");
    const create = async (options: VercelSandboxCreateOptions) => {
      // SAFETY: VercelSandboxCreateOptions is a subset of the create options of @vercel/sandbox.
      const sdkOptions = options as Parameters<typeof Sandbox.getOrCreate>[0];
      const instance: unknown = options.name ? await Sandbox.getOrCreate(sdkOptions) : await Sandbox.create(sdkOptions);
      // SAFETY: VercelSandboxInstance lists only the Sandbox members of @vercel/sandbox that this driver calls.
      return instance as VercelSandboxInstance;
    };
    return async (options: VercelSandboxCreateOptions) => await create(options).catch((error: unknown) => {
      if (isVercelOidcContextError(error)) throw sandboxErrorDiagnostics.SANDBOX_VERCEL_CREDENTIALS_MISSING({ cause: error });
      throw error;
    });
  } catch (error) {
    throw sandboxErrorDiagnostics.SANDBOX_R0142({ message: `[vitehub] The vercel Sandbox runtime requires @vercel/sandbox: ${error instanceof Error ? error.message : error}` });
  }
}

const vercelOidcContextErrorNames = new Set(["LocalOidcContextError", "VercelOidcContextError"]);

/**
 * True when `@vercel/sandbox` found no token, team, and project, and no OIDC token. The SDK does not export these
 * error classes, so the check reads the `name` that their constructors set.
 */
export function isVercelOidcContextError(error: unknown): boolean {
  return error instanceof Error && vercelOidcContextErrorNames.has(error.name);
}

function isMissingFile(error: unknown) {
  return error !== null
    && typeof error === "object"
    && Object.hasOwn(error, "code")
    && Reflect.get(error, "code") === "ENOENT";
}

function isMissingStatError(error: unknown) {
  if (error === null || typeof error !== "object" || !Object.hasOwn(error, "code")) return false;
  const code = Reflect.get(error, "code");
  return code === "ENOENT" || code === "ENOTDIR";
}

function toVercelFileEntry(path: string, stat: VercelFileStat): SandboxFileEntry {
  return {
    path,
    size: stat.isFile() ? stat.size : undefined,
    type: stat.isDirectory() ? "directory" : stat.isSymbolicLink() ? "symlink" : "file",
  };
}

function createVercelSession(
  id: string,
  instance: VercelSandboxInstance,
  baseEnv: Record<string, string>,
  ports: readonly number[] | undefined,
  workspace: string,
  brokered: ReadonlyMap<string, VercelNetworkRule[]>,
  persistent: boolean,
): RuntimeSession {
  let destroyPromise: Promise<void> | undefined;
  const stopInstance = async () => {
    if (instance.stop) await instance.stop({ blocking: true });
    else await instance[Symbol.asyncDispose]?.();
  };
  const startCommand = (options: Parameters<RuntimeSession["run"]>[0]) => {
    options.abortSignal?.throwIfAborted();
    return instance.runCommand({
      args: ["-c", options.command],
      cmd: "sh",
      cwd: options.workingDirectory ?? workspace,
      detached: true,
      env: { ...baseEnv, ...options.env },
      signal: options.abortSignal,
      ...(options.stdin ? { stdin: true } : {}),
    });
  };
  const run = async (options: Parameters<RuntimeSession["run"]>[0]) => {
    const process = await startCommand(options);
    let abort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      abort = () => {
        void process.kill("SIGKILL").catch(() => undefined);
        reject(options.abortSignal!.reason);
      };
      options.abortSignal?.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([collectProcessOutput(process), aborted]);
    } finally {
      if (abort) options.abortSignal?.removeEventListener("abort", abort);
    }
  };
  const fs = instance.fs;
  return {
    defaultWorkingDirectory: workspace,
    id,
    supportsListExclude: true,
    ...(ports?.length ? { ports } : {}),
    async destroy() {
      destroyPromise ??= persistent && instance.delete ? instance.delete() : stopInstance();
      try {
        await destroyPromise;
      } catch (error) {
        destroyPromise = undefined;
        throw error;
      }
    },
    ...(instance.extendTimeout
      ? {
          async extend(milliseconds: number) {
            await instance.extendTimeout!(milliseconds);
          },
        }
      : {}),
    ...(instance.snapshot
      ? {
          async snapshot({ expiration }: { expiration?: number }) {
            return (await instance.snapshot!(expiration === undefined ? {} : { expiration })).snapshotId;
          },
        }
      : {}),
    ...(instance.updateNetworkPolicy
      ? {
          async setNetworkPolicy(policy: SandboxNetworkPolicy) {
            await instance.updateNetworkPolicy!(keepCredentialRules(policy, brokered, true));
          },
        }
      : {}),
    async existsFile({ abortSignal, path }) {
      abortSignal?.throwIfAborted();
      if (fs?.exists) return await fs.exists(path, { signal: abortSignal });
      if (fs?.access) {
        try {
          await fs.access(path, { signal: abortSignal });
          return true;
        } catch (error) {
          if (isMissingFile(error)) return false;
          throw error;
        }
      }
      return (await run({ abortSignal, command: `test -e ${shellQuote(path)}` })).exitCode === 0;
    },
    ...(ports?.length
      ? {
          async getPortUrl({ port, protocol = "http" }: { port: number; protocol?: "http" | "https" | "ws" }) {
            if (!ports.includes(port)) throw sandboxErrorDiagnostics.SANDBOX_R0143({ message: `[vitehub] Vercel Sandbox port ${port} was not declared in runtime.ports.` });
            const url = new URL(instance.domain(port));
            url.protocol = protocol === "ws"
              ? url.protocol === "https:" ? "wss:" : "ws:"
              : `${protocol}:`;
            return String(url);
          },
        }
      : undefined),
    async listFiles({ abortSignal, exclude, path, recursive }) {
      abortSignal?.throwIfAborted();
      if (!fs?.readdir) {
        return await listCommandFiles(
          run,
          { abortSignal, exclude, path, recursive },
          result => sandboxErrorDiagnostics.SANDBOX_R0145({ message: result.stderr }),
        );
      }
      const excluded = normalizeExcludedSandboxPaths(exclude);
      if (isExcludedSandboxPath(path, excluded)) return [];
      const listConcurrency = 16;
      const entries: SandboxFileEntry[] = [];
      let frontier = [path];
      while (frontier.length > 0) {
        abortSignal?.throwIfAborted();
        const childBatches = await mapWithLimit(frontier, listConcurrency, async (directory) => {
          abortSignal?.throwIfAborted();
          const names = await fs.readdir!(directory, { signal: abortSignal });
          const children: string[] = [];
          for (const name of names) {
            const child = posix.join(directory, name);
            if (!isExcludedSandboxPath(child, excluded)) children.push(child);
          }
          return children;
        });
        const children = childBatches.flat();
        if (!children.length) break;
        const stated = await mapWithLimit(children, listConcurrency, async (child) => {
          abortSignal?.throwIfAborted();
          const stat = fs.lstat
            ? await fs.lstat(child, { signal: abortSignal })
            : await fs.stat(child, { signal: abortSignal });
          return toVercelFileEntry(child, stat);
        });
        const nextFrontier: string[] = [];
        for (const entry of stated) {
          entries.push(entry);
          if (recursive && entry.type === "directory") nextFrontier.push(entry.path);
        }
        frontier = nextFrontier;
      }
      return entries.sort((left, right) => left.path.localeCompare(right.path));
    },
    async makeDirectory({ abortSignal, path, recursive }) {
      abortSignal?.throwIfAborted();
      if (fs?.mkdir) {
        await fs.mkdir(path, { recursive, signal: abortSignal });
        return;
      }
      if (recursive) {
        await instance.mkDir(path, { signal: abortSignal });
        return;
      }
      await instance.mkDir(path, { signal: abortSignal });
    },
    ...(fs?.rename
      ? {
          async moveFile({ abortSignal, destination, source }: { abortSignal?: AbortSignal; destination: string; source: string }) {
            await fs.rename(source, destination, { signal: abortSignal });
          },
        }
      : {}),
    async readBinaryFile({ abortSignal, path }) {
      abortSignal?.throwIfAborted();
      try {
        const contents = fs?.readFile
          ? await fs.readFile(path, { signal: abortSignal })
          : await instance.readFileToBuffer({ path }, { signal: abortSignal });
        return contents === null ? null : new Uint8Array(contents);
      } catch (error) {
        if (isMissingFile(error)) return null;
        throw error;
      }
    },
    async removeFile({ abortSignal, path, recursive }) {
      abortSignal?.throwIfAborted();
      if (fs?.rm) {
        await fs.rm(path, { force: true, recursive, signal: abortSignal });
        return;
      }
      const result = await run({
        abortSignal,
        command: recursive
          ? `rm -rf -- ${shellQuote(path)}`
          : `if test -d ${shellQuote(path)}; then rmdir -- ${shellQuote(path)}; else rm -f -- ${shellQuote(path)}; fi`,
      });
      if (result.exitCode !== 0) throw sandboxErrorDiagnostics.SANDBOX_R0144({ message: result.stderr });
    },
    run,
    async runWithInput(options, input) {
      const process = await startCommand({ ...options, stdin: true });
      const controller = new AbortController();
      const signal = controller.signal;
      const onAbort = () => controller.abort(options.abortSignal?.reason);
      if (options.abortSignal?.aborted) onAbort();
      else options.abortSignal?.addEventListener("abort", onAbort, { once: true });
      try {
        signal.throwIfAborted();
        const [result] = await abortable(Promise.all([
          collectProcessOutput({
            stderr: () => process.stderr({ signal }),
            stdout: () => process.stdout({ signal }),
            wait: () => process.wait({ signal }),
          }),
          writeVercelInput(process, input, signal),
        ]), signal);
        return result;
      } catch (error) {
        controller.abort(error);
        void process.kill("SIGKILL").catch(() => undefined);
        throw error;
      } finally {
        options.abortSignal?.removeEventListener("abort", onAbort);
      }
    },
    async spawn(options) {
      const process = await startCommand(options);
      return killOnAbort(vercelProcess(process, options.stdin), options.abortSignal);
    },
    async statFile({ abortSignal, path }) {
      abortSignal?.throwIfAborted();
      if (!fs?.lstat && !fs?.stat) {
        return await statCommandFile(
          run,
          { abortSignal, path },
          result => sandboxErrorDiagnostics.SANDBOX_R0145({ message: result.stderr }),
        );
      }
      try {
        const stat = fs.lstat
          ? await fs.lstat(path, { signal: abortSignal })
          : await fs.stat(path, { signal: abortSignal });
        return toVercelFileEntry(path, stat);
      } catch (error) {
        if (isMissingStatError(error)) return null;
        throw error;
      }
    },
    async stop() {
      if (persistent) await stopInstance();
    },
    async writeBinaryFile({ abortSignal, content, path }) {
      abortSignal?.throwIfAborted();
      if (fs?.writeFile) {
        await fs.writeFile(path, content, { signal: abortSignal });
        return;
      }
      await instance.writeFiles([{ content, path }], { signal: abortSignal });
    },
  };
}

async function writeVercelInput(process: VercelSandboxCommand, input: Uint8Array, abortSignal: AbortSignal) {
  try {
    if (input.length) await process.writeStdin(input, { abortSignal });
    await process.closeStdin({ abortSignal });
  } catch (error) {
    abortSignal.throwIfAborted();
    const failure = error as { response?: { status?: number }; json?: { error?: { code?: string } } } | undefined;
    const status = failure?.response?.status;
    if (status !== 404 && !(status === 400 && failure?.json?.error?.code === "command_stdin_unavailable")) throw error;
  }
}

function vercelProcess(process: VercelSandboxCommand, stdin: boolean | undefined): RuntimeProcess {
  const wait = process.wait();
  const output = streamLogs(process);
  return {
    ...output,
    ...(stdin
      ? {
          stdin: new WritableStream<Uint8Array>({
            abort: async () => await process.closeStdin(),
            close: async () => await process.closeStdin(),
            write: async chunk => await process.writeStdin(chunk),
          }),
        }
      : {}),
    async kill(signal?: string) {
      await process.kill(vercelSignal(signal));
    },
    async wait() {
      return await wait;
    },
  };
}

function streamLogs(command: VercelSandboxCommand) {
  const bufferLimit = 1024 * 1024;
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const iterator = command.logs({ signal: abort.signal })[Symbol.asyncIterator]();
  const open = new Map<"stderr" | "stdout", ReadableStreamDefaultController<Uint8Array>>();
  let stopped = false;
  const isAbortReason = (error: unknown) => error === abort.signal.reason || (error instanceof Error && error.name === "AbortError");
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    abort.abort();
    try {
      await iterator.return?.();
    } catch (error) {
      if (!isAbortReason(error)) throw error;
    }
  };
  const stream = (name: "stderr" | "stdout") => new ReadableStream<Uint8Array>({
    cancel() {
      open.delete(name);
      if (open.size === 0) return stop();
    },
    start(controller) {
      open.set(name, controller);
    },
  }, new ByteLengthQueuingStrategy({ highWaterMark: bufferLimit }));
  const output = { stderr: stream("stderr"), stdout: stream("stdout") };
  void (async () => {
    try {
      try {
        while (open.size > 0) {
          const entry = await iterator.next();
          if (entry.done) break;
          const line = entry.value;
          const controller = open.get(line.stream);
          if (!controller || line.data.length === 0) continue;
          const chunk = new Uint8Array(Math.min(line.data.length * 3, controller.desiredSize ?? 0));
          const { read, written } = encoder.encodeInto(line.data, chunk);
          if (read < line.data.length) {
            controller.error(sandboxErrorDiagnostics.SANDBOX_R0159({ message: `Vercel ${line.stream} exceeded the ${bufferLimit}-byte output buffer limit. Consume both streams concurrently or cancel unused output.` }));
            open.delete(line.stream);
          } else {
            controller.enqueue(written === chunk.byteLength ? chunk : chunk.slice(0, written));
          }
        }
      } catch (readError) {
        await stop().catch(closeError => {
          throw new AggregateError([readError, closeError], "Vercel logs failed to read and close", { cause: readError });
        });
        throw readError;
      }
      await stop();
      for (const controller of open.values()) controller.close();
    } catch (error) {
      for (const controller of open.values()) controller.error(error);
    } finally {
      open.clear();
    }
  })();
  return output;
}

function vercelSignal(signal: string | undefined): VercelSandboxSignal | undefined {
  if (signal === undefined) return undefined;
  if (/^\d+$/.test(signal)) return Number(signal);
  const name = `SIG${signal.toUpperCase().replace(/^SIG/, "")}`;
  const known = vercelSignalNames.find(value => value === name);
  if (!known)
    throw sandboxErrorDiagnostics.SANDBOX_R0165({ runtime: "Vercel", signal: String(signal) });
  return known;
}
