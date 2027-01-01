import type { ExecutionAuthority } from "@vite-hub/runtime";
import type { SandboxCapabilities } from "./capabilities.ts";
import type { CloudflareSandboxOptions } from "./cloudflare.ts";
import type { ContainerSandboxOptions } from "./internal/container.ts";
import type { CrabboxOptions } from "./internal/crabbox.ts";
import type { SandboxNetworkPolicy } from "./internal/network-policy.ts";
import type { TrustedHostOptions } from "./internal/trusted-host.ts";
import type { VercelSandboxOptions } from "./vercel.ts";

export { useSandbox } from "./use-sandbox.ts";
export type { SandboxCommandOptions, SandboxConfigDriver, SandboxDriver, SandboxDriverName, SandboxHandle, SandboxProcessOptions, SandboxSnapshot, SandboxStatus, UseSandboxOptions } from "./use-sandbox.ts";
export type { SandboxCapabilities } from "./capabilities.ts";
export type { SandboxRuntimeDriver } from "./internal/driver.ts";
export type { SandboxCredential, SandboxNetworkPolicy, SandboxSettings } from "./internal/network-policy.ts";
export { sandboxErrors } from "./errors.ts";
export type { SandboxErrorCode } from "./errors.ts";
export type { CommandResult, FileEntry, FileStat, FileSystem } from "@vite-hub/runtime/execution";

export type SandboxRequirement =
  | string
  | {
      args?: readonly string[];
      command: string;
      name?: string;
      timeout?: number;
    };

export type SandboxValue<T, Context> =
  | T
  | ((context: Context) => T | undefined | Promise<T | undefined>);

export type SandboxFile<Context> =
  | { contents: SandboxValue<string | Uint8Array, Context> }
  | { from: string };

export interface SandboxHome<Context> {
  files?: Readonly<Record<string, SandboxFile<Context>>>;
  state?: Readonly<
    Record<
      string,
      {
        key: string;
        seed?: Readonly<Record<string, SandboxFile<Context>>>;
      }
    >
  >;
}

export interface SandboxCheckout<Context> {
  ref: SandboxValue<string, Context>;
  remote: SandboxValue<string, Context>;
  sha: SandboxValue<string, Context>;
}

/**
 * Node.js and package manager for Sandbox commands. `"project"` reads both from
 * the project, the same as `{ node: "project", packageManager: "project" }`.
 */
export type SandboxToolchain = "project" | SandboxToolchainOptions;

export interface SandboxToolchainOptions {
  /** Node.js version, range, or alias used when the project pins none. */
  fallbackNode?: string;
  /** `"project"` (default) or a Node.js version, range, or alias such as `22`, `^22.11.0`, or `lts/*`. */
  node?: "project" | (string & {});
  /** `"project"` (default) reads package.json; `false` uses the npm bundled with Node.js; or `name@version`. */
  packageManager?: "project" | false | (string & {});
}

export interface SandboxToolchainPin {
  /** Project file or option that declared the version, such as `.node-version`. */
  readonly source: string;
  /** Declared version, range, or alias. */
  readonly version: string;
}

export interface SandboxToolchainPackageManagerPin extends SandboxToolchainPin {
  /** Expected `algorithm.hex` digest from a package.json packageManager value. */
  readonly integrity?: string;
  readonly name: "npm" | "pnpm" | "yarn";
}

export interface SandboxToolchainPins {
  readonly node: SandboxToolchainPin;
  readonly packageManager?: SandboxToolchainPackageManagerPin;
}

/** Normalized toolchain declaration passed to Sandbox runtimes. */
export interface SandboxToolchainInput {
  readonly fallbackNode?: string;
  readonly node: string;
  readonly packageManager: string | false;
  /** Pins read before the Sandbox opened. Runtimes read checkout pins after materialization. */
  readonly pins?: SandboxToolchainPins;
}

export interface SandboxToolchainPlan {
  readonly node?: SandboxToolchainPin;
  readonly packageManager?: SandboxToolchainPackageManagerPin;
  /** `checkout` pins are read from the Sandbox checkout each time it opens. */
  readonly source: "checkout" | "project";
}

/** Toolchain provisioned for an open Sandbox session. */
export interface SandboxResolvedToolchain {
  /** Directories prepended to PATH, in order. */
  readonly bin: readonly string[];
  readonly node: { readonly source: string; readonly version: string };
  readonly packageManager?: {
    readonly name: SandboxToolchainPackageManagerPin["name"];
    readonly source: string;
    readonly version: string;
  };
}

export interface SandboxDefinition<Context = unknown> {
  checkout?: SandboxCheckout<Context>;
  cwd?: SandboxValue<string, Context>;
  env?: Readonly<Record<string, SandboxValue<string, Context>>>;
  home?: SandboxHome<Context>;
  requires?: readonly SandboxRequirement[];
  runtime: SandboxRuntimeDefinition;
  /** Provision project-pinned Node.js and package manager before requirement checks. */
  toolchain?: SandboxToolchain;
}

export type BuiltInSandboxRuntimeName = "crabbox" | "trusted-host" | "vercel";

export type BuiltInSandboxRuntime =
  | BuiltInSandboxRuntimeName
  | ({ kind: "crabbox" } & CrabboxOptions)
  | ({ kind: "trusted-host" } & TrustedHostOptions)
  | ({ kind: "cloudflare" } & CloudflareSandboxOptions)
  | ({ kind: "container" } & ContainerSandboxOptions)
  | ({ kind: "vercel" } & VercelSandboxOptions);

export type SandboxRuntimeDefinition = BuiltInSandboxRuntime | SandboxRuntime;

export interface SandboxRuntime {
  readonly name: string;
  /** What the driver can do. Without it, `useSandbox()` assumes every operation and no network policy or credentials. */
  readonly capabilities?: SandboxCapabilities;
  /** Set when sessions reach loopback services of the ViteHub process, for example through SSH tunnels. */
  readonly network?: "direct";
  open(input: SandboxRuntimeInput, options: SandboxRuntimeOpenOptions): Promise<SandboxSession>;
  prepare(input: SandboxRuntimeInput): Promise<SandboxRuntimePlan>;
}

export interface SandboxOpenOptions {
  id?: string;
  /** Reach the Sandbox named `id` when it exists, and keep it when the session closes. `destroy()` deletes it. */
  resume?: boolean;
  initialize?: (
    session: SandboxSession,
    context: { signal?: AbortSignal },
  ) => Promise<void>;
  signal?: AbortSignal;
}

export interface SandboxRuntimeOpenOptions extends SandboxOpenOptions {
  readonly executionAuthority: ExecutionAuthority;
}

export interface SandboxExecOptions {
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  /** Input for the command. Without it, the command reads an empty, closed stdin. */
  stdin?: string | Uint8Array;
  timeout?: number;
}

export interface SandboxSpawnOptions extends Omit<SandboxExecOptions, "stdin"> {
  /**
   * Keep process input open and expose it as `SandboxProcess.stdin`.
   * The `vercel` and `cloudflare` runtimes forward input only when this is set, because a command that reads stdin then waits for the caller to close it.
   * The `container` runtime also forwards input only when this is set.
   * `trusted-host` and `crabbox` always forward input.
   */
  stdin?: boolean;
}

export interface SandboxExecResult {
  readonly code: number;
  readonly ok: boolean;
  readonly stderr: string;
  readonly stdout: string;
}

export interface SandboxProcessExit {
  readonly code: number;
}

export interface SandboxProcess {
  readonly pid?: number;
  readonly stderr: ReadableStream<Uint8Array>;
  /** Process input. Present only when the runtime forwards stdin to the command. */
  readonly stdin?: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  kill(signal?: string): Promise<void>;
  wait(): Promise<SandboxProcessExit>;
}

export interface SandboxFileEntry {
  readonly path: string;
  readonly size?: number;
  readonly type: "directory" | "file" | "symlink";
}

export interface SandboxFileOptions {
  signal?: AbortSignal;
}

export interface SandboxListFilesOptions extends SandboxFileOptions {
  exclude?: readonly string[];
  recursive?: boolean;
}

export interface SandboxRemoveFileOptions extends SandboxFileOptions {
  recursive?: boolean;
}

export interface SandboxFiles {
  exists(path: string, options?: SandboxFileOptions): Promise<boolean>;
  list(path: string, options?: SandboxListFilesOptions): Promise<readonly SandboxFileEntry[]>;
  mkdir(path: string, options?: SandboxFileOptions & { recursive?: boolean }): Promise<void>;
  readFile(path: string, options?: SandboxFileOptions): Promise<Uint8Array | null>;
  /**
   * Returns the absolute path with every symlink resolved, also when a symlink points outside the session folder.
   * Throws `SANDBOX_FILE_NOT_FOUND` when the path or a symlink target does not exist.
   * Missing when the runtime has no native call and no shell.
   */
  realpath?(path: string, options?: SandboxFileOptions): Promise<string>;
  rename?(source: string, destination: string, options?: SandboxFileOptions): Promise<void>;
  rm(path: string, options?: SandboxRemoveFileOptions): Promise<void>;
  stat?(path: string, options?: SandboxFileOptions): Promise<SandboxFileEntry | null>;
  writeFile(path: string, contents: Uint8Array, options?: SandboxFileOptions): Promise<void>;
}

export interface SandboxPorts {
  readonly values: readonly number[];
  expose(port: number, options?: { protocol?: "http" | "https" | "ws" }): Promise<URL>;
}

export interface SandboxSession {
  readonly cwd: string;
  readonly executionAuthority: ExecutionAuthority;
  readonly fs: SandboxFiles;
  readonly id: string;
  readonly inspectionConcurrency?: number;
  readonly materializationConcurrency?: number;
  readonly ports?: SandboxPorts;
  /** Provisioned toolchain, when the Sandbox declares one. */
  readonly toolchain?: SandboxResolvedToolchain;
  readonly spawn?: (
    command: string,
    args?: readonly string[],
    options?: SandboxSpawnOptions,
  ) => Promise<SandboxProcess>;
  close(): Promise<void>;
  exec(
    command: string,
    args?: readonly string[],
    options?: SandboxExecOptions,
  ): Promise<SandboxExecResult>;
  /** Replace the session workspace with a host checkout's working tree, when the runtime has a faster transfer. */
  importWorkspace?(checkout: string, signal?: AbortSignal): Promise<void>;
  /** Install the workspace's dependencies inside the session instead of receiving the host's installed outputs. */
  refreshDependencies?(checkout: string, signal?: AbortSignal): Promise<void>;
  /** Absolute directory a Workspace Session may empty and populate. Omit for caller-owned directories. */
  readonly workspaceTarget?: string;
  /** Adds time before the session stops. Missing when the runtime has no time limit. */
  extend?(milliseconds: number): Promise<void>;
  /** Changes the network of the running session. Missing when the runtime fixes it when it opens. */
  setNetworkPolicy?(policy: SandboxNetworkPolicy): Promise<void>;
  /** Deletes the Sandbox and its files, also when the session opened with `resume`. Missing means `close()` deletes it. */
  destroy?(): Promise<void>;
  /** Saves the files of the Sandbox and returns the snapshot id. Missing when the runtime cannot save them. */
  snapshot?(options?: { expiration?: number }): Promise<string>;
}

export interface ResolvedSandboxFile {
  readonly resolve: () => Promise<Uint8Array>;
}

export interface ResolvedSandboxState {
  readonly key: string;
  readonly path: string;
  readonly projections: readonly string[];
  readonly seed: Readonly<Record<string, ResolvedSandboxFile>>;
}

export interface ResolvedSandboxPlan {
  readonly env: Readonly<Record<string, () => Promise<string>>>;
  readonly files: Readonly<Record<string, ResolvedSandboxFile>>;
  readonly state: readonly ResolvedSandboxState[];
}

export interface ResolvedSandboxRequirementInput {
  readonly args: readonly string[];
  readonly command: string;
  readonly name: string;
  readonly timeout?: number;
}

export interface SandboxRuntimeInput {
  checkout?: ResolvedSandboxCheckout;
  cwd?: string;
  identity: string;
  plan: ResolvedSandboxPlan;
  requirements: readonly ResolvedSandboxRequirementInput[];
  toolchain?: SandboxToolchainInput;
}

export interface ResolvedSandboxCheckout {
  readonly ref: string;
  readonly remote: string;
  readonly sha: string;
}

export interface SandboxEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface SandboxResolvedRequirement {
  readonly command: string;
  readonly name: string;
  readonly timeout?: number;
}

export interface SandboxPlan {
  readonly cache: {
    readonly state: "disposable";
  };
  readonly environment: SandboxEnvironment;
  readonly executionAuthority: ExecutionAuthority;
  readonly home: {
    readonly state: readonly {
      readonly identity: string;
      readonly path: string;
    }[];
  };
  readonly identity: string;
  readonly requirements: readonly SandboxResolvedRequirement[];
  readonly runtime: string;
  readonly toolchain?: SandboxToolchainPlan;
  readonly workspace: {
    readonly path?: string;
    readonly state: "authoritative" | "disposable";
    readonly workDir?: "." | "workspace";
  };
}

export type SandboxRuntimePlan = Omit<SandboxPlan, "home"> & {
  readonly home?: SandboxPlan["home"];
};

export interface Sandbox {
  readonly plan: SandboxPlan;
  open(options?: SandboxOpenOptions): Promise<SandboxSession>;
}

export interface ResolveSandboxOptions {
  requires?: readonly SandboxRequirement[];
}

