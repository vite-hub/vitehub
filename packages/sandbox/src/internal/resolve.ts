import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve } from "node:path";
import { normalizeExecutionAuthority, type ExecutionAuthority } from "@vite-hub/runtime";
import { hasDeclaredSandboxRuntimeMember, isBuiltInSandboxRuntime } from "./runtime.ts";
import { sandboxErrorDiagnostics } from "../error-diagnostics.ts";
import type {
  BuiltInSandboxRuntime,
  ResolvedSandboxCheckout,
  ResolvedSandboxFile,
  ResolvedSandboxPlan,
  ResolvedSandboxRequirementInput,
  ResolveSandboxOptions,
  Sandbox,
  SandboxDefinition,
  SandboxFile,
  SandboxOpenOptions,
  SandboxRequirement,
  SandboxRuntime,
  SandboxRuntimeInput,
  SandboxToolchain,
  SandboxToolchainInput,
  SandboxValue,
} from "../index.ts";

const reservedRuntimeNames = new Set([
  "cloudflare",
  "container",
  "crabbox",
  "trusted-host",
  "vercel",
]);

function withoutKind<T extends { kind: string }>({ kind: _kind, ...options }: T): Omit<T, "kind"> {
  return options;
}

async function resolveSandboxRuntime(value: unknown): Promise<SandboxRuntime> {
  if (isSandboxRuntime(value)) {
    if (reservedRuntimeNames.has(value.name) && !isBuiltInSandboxRuntime(value)) {
      throw sandboxErrorDiagnostics.SANDBOX_R0030({ message: `[vitehub] Custom Sandbox runtimes cannot use the reserved name "${value.name}". Select the built-in runtime by value instead.` });
    }
    return value;
  }
  if (typeof value === "string") {
    if (value === "crabbox") {
      const { createCrabboxRuntime } = await import("./crabbox.ts");
      return createCrabboxRuntime();
    }
    if (value === "trusted-host") {
      const { createTrustedHostRuntime } = await import("./trusted-host.ts");
      return createTrustedHostRuntime();
    }
    if (value === "vercel") {
      const { createVercelRuntime } = await import("../vercel.ts");
      return createVercelRuntime();
    }
    throw sandboxErrorDiagnostics.SANDBOX_R0031({ message: `[vitehub] Unknown Sandbox runtime "${value}". Expected "crabbox", "trusted-host", "vercel", a tagged built-in configuration, or a custom runtime.` });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw sandboxErrorDiagnostics.SANDBOX_R0032({ message: "[vitehub] Sandbox requires an explicit built-in runtime value or custom runtime object." });
  }

  // SAFETY: The only objects left are tagged built-in configurations, and an unknown `kind` throws below.
  const config = value as Exclude<BuiltInSandboxRuntime, string>;
  const kind: unknown = config.kind;
  if (config.kind === "crabbox") {
    const options = withoutKind(config);
    const { createCrabboxRuntime } = await import("./crabbox.ts");
    return createCrabboxRuntime(options);
  }
  if (config.kind === "trusted-host") {
    const options = withoutKind(config);
    const { createTrustedHostRuntime } = await import("./trusted-host.ts");
    return createTrustedHostRuntime(options);
  }
  if (config.kind === "cloudflare") {
    const options = withoutKind(config);
    const { createCloudflareRuntime } = await import("../cloudflare.ts");
    return createCloudflareRuntime(options);
  }
  if (config.kind === "vercel") {
    const options = withoutKind(config);
    const { createVercelRuntime } = await import("../vercel.ts");
    return createVercelRuntime(options);
  }
  if (config.kind === "container") {
    const options = withoutKind(config);
    const { createContainerRuntime } = await import("./container.ts");
    return createContainerRuntime(options);
  }
  throw sandboxErrorDiagnostics.SANDBOX_R0033({ message: `[vitehub] Unknown Sandbox runtime kind "${String(kind)}". Expected "crabbox", "trusted-host", "cloudflare", "container", or "vercel".` });
}

function isSandboxRuntime(value: unknown): value is SandboxRuntime {
  if (!value || typeof value !== "object") return false;
  // SAFETY: The value is a non-null object, and each member is checked before use.
  const runtime = value as Partial<SandboxRuntime>;
  return hasDeclaredSandboxRuntimeMember(runtime, "name")
    && hasDeclaredSandboxRuntimeMember(runtime, "open")
    && hasDeclaredSandboxRuntimeMember(runtime, "prepare")
    && typeof runtime.name === "string"
    && typeof runtime.open === "function"
    && typeof runtime.prepare === "function";
}

const reservedEnvironment = new Set([
  "CODEX_HOME",
  "HOME",
  "INIT_CWD",
  "OLDPWD",
  "PWD",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
]);

export async function resolveSandbox<Context>(
  definition: SandboxDefinition<Context>,
  context: Context,
  options: ResolveSandboxOptions = {},
): Promise<Sandbox> {
  if (!definition || typeof definition !== "object")
    throw sandboxErrorDiagnostics.SANDBOX_R0034({ message: "[vitehub] Sandbox requires a definition." });
  const runtime = await resolveSandboxRuntime(definition.runtime);
  if (definition.cwd !== undefined && definition.checkout !== undefined) {
    throw sandboxErrorDiagnostics.SANDBOX_R0035({ message: "[vitehub] Sandbox checkout cannot be combined with cwd." });
  }
  const cwdValue = await resolveValue(definition.cwd, context);
  const cwd = cwdValue === undefined ? undefined : resolve(resolveString(cwdValue, "cwd"));
  const checkout = definition.checkout
    ? {
        ref: resolveString(await resolveValue(definition.checkout.ref, context), "checkout ref"),
        remote: resolveString(
          await resolveValue(definition.checkout.remote, context),
          "checkout remote",
        ),
        sha: resolveSha(await resolveValue(definition.checkout.sha, context)),
      }
    : undefined;
  const plan = resolvePlan(definition, context, cwd || process.cwd());
  const toolchain = await resolveToolchain(definition.toolchain, checkout ? undefined : cwd || process.cwd());
  const requirements = normalizeRequirements([
    ...(checkout ? ["git"] : []),
    ...(toolchain ? ["node", ...(toolchain.pins?.packageManager ? [toolchain.pins.packageManager.name] : [])] : []),
    ...(definition.requires || []),
    ...(options.requires || []),
  ]);
  const input: SandboxRuntimeInput = {
    ...(checkout ? { checkout } : {}),
    ...(cwd ? { cwd } : {}),
    identity: planIdentity(plan, requirements, checkout, toolchain),
    plan,
    requirements,
    ...(toolchain ? { toolchain } : {}),
  };
  const prepared = await runtime.prepare(input);
  let executionAuthority: ExecutionAuthority;
  try {
    executionAuthority = normalizeExecutionAuthority(prepared.executionAuthority);
  } catch {
    throw sandboxErrorDiagnostics.SANDBOX_R0036({ message: `[vitehub] Sandbox runtime ${runtime.name} must declare executionAuthority.` });
  }
  const homeState = plan.state.map((state) => {
    const preparedState = prepared.home?.state.find(target => target.path === state.path);
    if (typeof preparedState?.identity !== "string" || !preparedState.identity) {
      throw sandboxErrorDiagnostics.SANDBOX_R0037({ message: `[vitehub] Sandbox runtime ${runtime.name} must declare an opaque Home state identity for ${state.path}.` });
    }
    return Object.freeze({ identity: preparedState.identity, path: state.path });
  });
  const sandboxPlan = Object.freeze({
    ...prepared,
    executionAuthority,
    home: Object.freeze({
      state: Object.freeze(homeState),
    }),
    ...(toolchain
      ? {
          toolchain: Object.freeze({
            ...(toolchain.pins?.node ? { node: toolchain.pins.node } : {}),
            ...(toolchain.pins?.packageManager ? { packageManager: toolchain.pins.packageManager } : {}),
            source: toolchain.pins ? "project" as const : "checkout" as const,
          }),
        }
      : {}),
  });
  return Object.freeze({
    async open(options?: SandboxOpenOptions) {
      options?.signal?.throwIfAborted();
      const session = await runtime.open(input, {
        ...options,
        executionAuthority: sandboxPlan.executionAuthority,
      });
      if (toolchain && !session.toolchain) {
        await session.close().catch(() => undefined);
        throw sandboxErrorDiagnostics.SANDBOX_R0156({ message: `[vitehub] Sandbox runtime ${runtime.name} does not provision toolchains. Use a built-in runtime or remove sandbox.toolchain.` });
      }
      return session;
    },
    plan: sandboxPlan,
  });
}

async function resolveToolchain(
  declaration: SandboxToolchain | undefined,
  projectRoot: string | undefined,
): Promise<SandboxToolchainInput | undefined> {
  if (declaration === undefined) return;
  const [{ normalizeToolchain, readToolchainPins, toolchainReadsProject }, { readHostProjectFiles }] = await Promise.all([
    import("./toolchain.ts"),
    import("./host-toolchain.ts"),
  ]);
  const toolchain = normalizeToolchain(declaration, "sandbox.toolchain");
  if (!toolchain) return;
  if (!projectRoot && toolchainReadsProject(toolchain)) return toolchain;
  const files = toolchainReadsProject(toolchain) ? await readHostProjectFiles(projectRoot!) : {};
  return Object.freeze({ ...toolchain, pins: readToolchainPins(toolchain, files) });
}

function planIdentity(
  plan: ResolvedSandboxPlan,
  requirements: readonly ResolvedSandboxRequirementInput[],
  checkout: ResolvedSandboxCheckout | undefined,
  toolchain: SandboxToolchainInput | undefined,
) {
  const value = JSON.stringify({
    checkout,
    toolchain,
    env: Object.keys(plan.env).toSorted(),
    files: Object.keys(plan.files).toSorted(),
    requirements,
    state: plan.state
      .map(({ key, path, seed }) => ({ key, path, seed: Object.keys(seed).toSorted() }))
      .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  });
  const fingerprint = createHash("sha256").update(value).digest("hex");
  const hasResolvedInputs =
    Object.keys(plan.env).length > 0 ||
    Object.keys(plan.files).length > 0 ||
    plan.state.some(({ seed }) => Object.keys(seed).length > 0);
  return hasResolvedInputs ? `${fingerprint}-${randomUUID()}` : fingerprint;
}

function resolvePlan<Context>(
  definition: SandboxDefinition<Context>,
  context: Context,
  sourceRoot: string,
): ResolvedSandboxPlan {
  if (
    definition.home !== undefined &&
    (!definition.home || typeof definition.home !== "object" || Array.isArray(definition.home))
  ) {
    throw sandboxErrorDiagnostics.SANDBOX_R0038({ message: "[vitehub] Sandbox home must be a declarative object." });
  }
  const env = Object.fromEntries(
    Object.entries(optionalRecord(definition.env, "env")).map(([name, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
        throw sandboxErrorDiagnostics.SANDBOX_R0039({ message: `[vitehub] Invalid Sandbox environment variable: ${name}` });
      if (reservedEnvironment.has(name))
        throw sandboxErrorDiagnostics.SANDBOX_R0040({ message: `[vitehub] ${name} is managed by the Sandbox runtime.` });
      return [
        name,
        async () => {
          const resolved = await resolveValue(value, context);
          if (resolved === undefined)
            throw sandboxErrorDiagnostics.SANDBOX_R0041({ message: `[vitehub] Sandbox environment value ${name} is required.` });
          return resolveString(resolved, `environment value ${name}`);
        },
      ];
    }),
  );
  const files = normalizeFiles(definition.home?.files, context, "home.files", sourceRoot);
  const state = Object.entries(optionalRecord(definition.home?.state, "home.state")).map(
    ([path, value]) => {
      const target = relativePath(path, "home.state target");
      if (
        !value ||
        typeof value !== "object" ||
        typeof value.key !== "string" ||
        !value.key.trim()
      ) {
        throw sandboxErrorDiagnostics.SANDBOX_R0042({ message: `[vitehub] Sandbox state ${path} requires a non-empty key.` });
      }
      const projections: string[] = [];
      return {
        key: value.key.trim(),
        path: target,
        projections,
        seed: normalizeFiles(value.seed, context, `home.state ${path} seed`, sourceRoot),
      };
    },
  );
  const stateKeys = new Set<string>();
  for (const value of state) {
    if (stateKeys.has(value.key))
      throw sandboxErrorDiagnostics.SANDBOX_R0043({ message: `[vitehub] Sandbox state keys must be unique: ${value.key}` });
    stateKeys.add(value.key);
  }
  validateTargets(
    Object.keys(files),
    state.map((value) => value.path),
  );
  for (const value of state) {
    const projectedFiles = Object.keys(files)
      .filter((file) => isDescendant(file, value.path))
      .map((file) => file.slice(value.path.length + 1));
    value.projections.push(...projectedFiles.toSorted());
    validateFileTargets(
      [...Object.keys(value.seed), ...projectedFiles],
      `home.state ${value.path} projected`,
    );
  }
  return {
    env: Object.freeze(env),
    files: Object.freeze(files),
    state: Object.freeze(state),
  };
}

function normalizeFiles<Context>(
  input: Readonly<Record<string, SandboxFile<Context>>> | undefined,
  context: Context,
  label: string,
  sourceRoot: string,
): Record<string, ResolvedSandboxFile> {
  const files = Object.fromEntries(
    Object.entries(optionalRecord(input, label)).map(([path, value]) => {
      const target = relativePath(path, `${label} target`);
      if (!value || typeof value !== "object")
        throw sandboxErrorDiagnostics.SANDBOX_R0044({ message: `[vitehub] Sandbox file ${path} requires from or contents.` });
      const hasFrom = "from" in value;
      const hasContents = "contents" in value;
      const ownsFrom = Object.hasOwn(value, "from");
      const ownsContents = Object.hasOwn(value, "contents");
      if ((hasFrom !== ownsFrom) || (hasContents !== ownsContents))
        throw sandboxErrorDiagnostics.SANDBOX_R0046({ message: `[vitehub] Sandbox file ${path} requires exactly one of from or contents.` });
      if (hasFrom && ownsFrom) {
        if (Object.keys(value).length !== 1 || typeof value.from !== "string")
          throw sandboxErrorDiagnostics.SANDBOX_R0045({ message: `[vitehub] Sandbox file ${path} requires exactly one of from or contents.` });
        const source = relativePath(value.from, `${label} source`);
        return [target, { resolve: async () => await readProjectFile(source) }];
      }
      if (!(hasContents && ownsContents) || Object.keys(value).length !== 1)
        throw sandboxErrorDiagnostics.SANDBOX_R0046({ message: `[vitehub] Sandbox file ${path} requires exactly one of from or contents.` });
      return [
        target,
        {
          resolve: async () => {
            const resolved = await resolveValue(value.contents, context);
            if (resolved === undefined) throw sandboxErrorDiagnostics.SANDBOX_R0047({ message: `[vitehub] Sandbox file ${path} is required.` });
            if (typeof resolved === "string") return new TextEncoder().encode(resolved);
            if (isUint8ArrayValue(resolved)) return resolved;
            throw sandboxErrorDiagnostics.SANDBOX_R0048({ message: `[vitehub] Sandbox file ${path} must resolve to text or bytes.` });
          },
        },
      ];
    }),
  );
  validateFileTargets(Object.keys(files), label);
  return files;

  async function readProjectFile(path: string) {
    const root = await realpath(sourceRoot).catch(() => resolve(sourceRoot));
    const source = await realpath(resolve(root, path)).catch(() => undefined);
    const sourcePath = source ? relative(root, source) : undefined;
    if (!source || !sourcePath || sourcePath.startsWith("..") || isAbsolute(sourcePath)) {
      throw sandboxErrorDiagnostics.SANDBOX_R0049({ message: `[vitehub] Sandbox project file is unavailable: ${path}` });
    }
    return new Uint8Array(await readFile(source));
  }
}

function isUint8ArrayValue(value: unknown): value is Uint8Array {
  if (!ArrayBuffer.isView(value)) return false;
  try {
    const elementType = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(Uint8Array.prototype),
      Symbol.toStringTag,
    )?.get;
    return !!elementType && Reflect.apply(elementType, value, []) === "Uint8Array";
  } catch {
    return false;
  }
}

function validateFileTargets(files: readonly string[], label: string) {
  if (files.length < 2) return;
  const positions = new Map<string, number>();
  for (const [index, file] of files.entries()) {
    if (!positions.has(file)) positions.set(file, index);
  }
  let first = files.length;
  let second = files.length;
  for (const [index, file] of files.entries()) {
    for (let end = file.length; end > 0; end = file.lastIndexOf("/", end - 1)) {
      const target = positions.get(file.slice(0, end));
      if (target === undefined || target === index) continue;
      const left = Math.min(index, target);
      const right = Math.max(index, target);
      if (left < first || (left === first && right < second)) {
        first = left;
        second = right;
      }
    }
  }
  if (first < files.length) {
    throw sandboxErrorDiagnostics.SANDBOX_R0050({ message: `[vitehub] Sandbox ${label} targets conflict: ${files[first]} and ${files[second]}` });
  }
}

function validateTargets(files: readonly string[], state: readonly string[]) {
  for (let index = 0; index < state.length; index++) {
    for (let other = index + 1; other < state.length; other++) {
      if (isDescendant(state[index], state[other]) || isDescendant(state[other], state[index])) {
        throw sandboxErrorDiagnostics.SANDBOX_R0051({ message: `[vitehub] Sandbox state targets overlap: ${state[index]} and ${state[other]}` });
      }
    }
  }
  for (const file of files) {
    for (const directory of state) {
      if (file === directory || isDescendant(directory, file)) {
        throw sandboxErrorDiagnostics.SANDBOX_R0052({ message: `[vitehub] Sandbox file and state targets conflict: ${file} and ${directory}` });
      }
    }
  }
}

function isDescendant(path: string, parent: string) {
  return path.startsWith(`${parent}/`);
}

function optionalRecord<T>(
  value: Readonly<Record<string, T>> | undefined,
  label: string,
): Readonly<Record<string, T>> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw sandboxErrorDiagnostics.SANDBOX_R0053({ message: `[vitehub] Sandbox ${label} must be an object.` });
  return value;
}

function relativePath(value: string, label: string) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\0") ||
    value.includes("\\") ||
    isAbsolute(value)
  ) {
    throw sandboxErrorDiagnostics.SANDBOX_R0054({ message: `[vitehub] Sandbox ${label} must be a non-empty relative POSIX path.` });
  }
  const normalized = posix.normalize(value);
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized !== value
  ) {
    throw sandboxErrorDiagnostics.SANDBOX_R0055({ message: `[vitehub] Sandbox ${label} must be a non-empty relative POSIX path.` });
  }
  return normalized;
}

function normalizeRequirements(
  input: readonly SandboxRequirement[],
): readonly ResolvedSandboxRequirementInput[] {
  const requirements = input.map((value): ResolvedSandboxRequirementInput => {
    if (typeof value === "string") {
      if (!value.trim())
        throw sandboxErrorDiagnostics.SANDBOX_R0056({ message: "[vitehub] Sandbox requirements must be non-empty commands." });
      const command = value.trim();
      if (command.includes("\0"))
        throw sandboxErrorDiagnostics.SANDBOX_R0057({ message: "[vitehub] Sandbox requirement commands and arguments cannot contain NUL." });
      return { args: [], command, name: command };
    }
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.command !== "string" ||
      !value.command.trim()
    ) {
      throw sandboxErrorDiagnostics.SANDBOX_R0058({ message: "[vitehub] Sandbox requirements must be commands or direct command checks." });
    }
    const rawArgs = value.args;
    if (rawArgs !== undefined && !Array.isArray(rawArgs))
      throw sandboxErrorDiagnostics.SANDBOX_R0059({ message: "[vitehub] Sandbox requirement arguments must be an array of strings." });
    const args = rawArgs === undefined ? [] : [...rawArgs];
    if (args.some((argument) => typeof argument !== "string"))
      throw sandboxErrorDiagnostics.SANDBOX_R0059({ message: "[vitehub] Sandbox requirement arguments must be strings." });
    const command = value.command.trim();
    if (command.includes("\0") || args.some((argument) => argument.includes("\0")))
      throw sandboxErrorDiagnostics.SANDBOX_R0060({ message: "[vitehub] Sandbox requirement commands and arguments cannot contain NUL." });
    const name = value.name?.trim() || [command, ...args].join(" ");
    const timeout = value.timeout;
    if (
      timeout !== undefined
      && (!Number.isInteger(timeout) || timeout <= 0 || timeout > 2 ** 31 - 1)
    ) {
      throw sandboxErrorDiagnostics.SANDBOX_R0061({ message: "[vitehub] Sandbox requirement timeout must be a positive integer no greater than 2147483647ms." });
    }
    return { args, command, name, ...(timeout === undefined ? {} : { timeout }) };
  });
  return [...new Map(requirements.map((value) => [JSON.stringify(value), value])).values()];
}

function resolveString(value: unknown, label: string) {
  if (typeof value !== "string" || !value)
    throw sandboxErrorDiagnostics.SANDBOX_R0062({ message: `[vitehub] Sandbox ${label} must resolve to a non-empty string.` });
  if (value.includes("\0")) throw sandboxErrorDiagnostics.SANDBOX_R0063({ message: `[vitehub] Sandbox ${label} cannot contain NUL.` });
  return value;
}

function resolveSha(value: unknown) {
  const sha = resolveString(value, "checkout sha").toLowerCase();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
    throw sandboxErrorDiagnostics.SANDBOX_R0064({ message: "[vitehub] Sandbox checkout sha must be a full Git object id." });
  }
  return sha;
}

async function resolveValue<T, Context>(
  value: SandboxValue<T, Context> | undefined,
  context: Context,
): Promise<T | undefined> {
  // SAFETY: A function SandboxValue always takes the context and returns the value.
  return typeof value === "function"
    ? await (value as (context: Context) => T | undefined | Promise<T | undefined>)(context)
    : value;
}
