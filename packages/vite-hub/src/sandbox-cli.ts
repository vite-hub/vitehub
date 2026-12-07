import { parseArgs } from "node:util";

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts";
import { assertFeaturePackages } from "./internal/optional-owners.ts";

import type { ViteHubCliCommandNamespace, ViteHubCliContext } from "@vite-hub/internal/cli";
import type { SandboxHandle } from "@vite-hub/sandbox";

const serveUsage =
  "vitehub sandbox serve --user <name> --host-key <file> --authorized-key <file> [--host <address>] [--port <port>] [--cwd <dir>] [--drain-timeout <ms>]";
const checkUsage =
  "vitehub sandbox check --user <name> --identity-file <file> [--host-key-file <file> | --known-hosts-file <file>] [--host <address>] [--port <port>] [--driver <codex|claude-code>] [--timeout <ms>]";

const statusUsage = "vitehub sandbox status <id> [--driver <cloudflare|container|crabbox|trusted-host|vercel>] [--json]";

const sandboxDriverNames = ["cloudflare", "container", "crabbox", "trusted-host", "vercel"] as const;

type Values = Record<string, string | boolean | undefined>;

const maxTimeoutMs = 2_147_483_647;

function option(
  values: Values,
  name: string,
  env: NodeJS.ProcessEnv,
  ...fallbacks: string[]
): string | undefined {
  const value = values[name];
  if (typeof value === "string" && value) return value;
  for (const key of fallbacks) {
    if (env[key]) return env[key];
  }
  return undefined;
}

function required(
  values: Values,
  name: string,
  env: NodeJS.ProcessEnv,
  ...fallbacks: string[]
): string {
  const value = option(values, name, env, ...fallbacks);
  if (!value)
    throw viteHubErrorDiagnostics.VITE_HUB_SANDBOX_CLI_OPTION_MISSING({
      option: `--${name}${fallbacks.length ? ` or ${fallbacks.join(" or ")}` : ""}`,
    });
  return value;
}

function port(values: Values, env: NodeJS.ProcessEnv): number {
  const value = Number(option(values, "port", env, "CRABBOX_STATIC_PORT", "SSH_PORT") ?? 2222);
  if (!Number.isInteger(value) || value < 1 || value > 65535)
    throw viteHubErrorDiagnostics.VITE_HUB_SANDBOX_CLI_PORT_INVALID();
  return value;
}

function drainTimeout(values: Values, env: NodeJS.ProcessEnv): number {
  const value = option(values, "drain-timeout", env, "VITEHUB_SANDBOX_DRAIN_TIMEOUT_MS") ?? "0";
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > maxTimeoutMs)
    throw viteHubErrorDiagnostics.VITE_HUB_SANDBOX_CLI_DRAIN_TIMEOUT_INVALID();
  return Number(value);
}

function parse(
  args: string[],
  options: Record<string, { type: "string" | "boolean"; short?: string }>,
): Values | undefined {
  const { values } = parseArgs({
    args,
    options: { ...options, help: { type: "boolean", short: "h" } },
    strict: true,
    allowPositionals: false,
  });
  return values.help ? undefined : values;
}

async function serve(args: string[], context: ViteHubCliContext): Promise<number> {
  const values = parse(args, {
    "authorized-key": { type: "string" },
    cwd: { type: "string" },
    "drain-timeout": { type: "string" },
    host: { type: "string" },
    "host-key": { type: "string" },
    port: { type: "string" },
    user: { type: "string" },
  });
  if (!values) {
    context.stdout.write(
      `Usage: ${serveUsage}\n\nServe authenticated SSH commands from this machine. It is not a sandbox.\n\nOn SIGTERM or SIGINT, stop accepting connections and wait up to --drain-timeout milliseconds\n(VITEHUB_SANDBOX_DRAIN_TIMEOUT_MS, default 0) for open connections to close. Then end their\ncommands and exit. A second signal ends the wait. A drain prints sandbox.draining and sandbox.closed events.\n`,
    );
    return 0;
  }
  const { env } = context;
  const drainTimeoutMs = drainTimeout(values, env);
  assertFeaturePackages(["sandboxTask"]);
  const { serveSsh } = await import("@vite-hub/sandbox/ssh");
  const server = await serveSsh({
    authorizedKeyFile: required(values, "authorized-key", env, "SSH_AUTHORIZED_KEY"),
    cwd: option(values, "cwd", env, "RUNNER_WORKSPACE") ?? context.cwd,
    host: option(values, "host", env) ?? "127.0.0.1",
    hostKeyFile: required(values, "host-key", env, "SSH_HOST_KEY"),
    port: port(values, env),
    user: required(values, "user", env, "CRABBOX_STATIC_USER"),
  });
  const signals = ["SIGINT", "SIGTERM"] as const;
  const running = new Promise<number>((resolve) => {
    let closing = false;
    const close = () => {
      if (closing) {
        void server.close();
        return;
      }
      closing = true;
      const drain = server.connections ? drainTimeoutMs : 0;
      if (drain)
        context.stdout.write(
          `${JSON.stringify({ event: "sandbox.draining", connections: server.connections, timeoutMs: drain })}\n`,
        );
      const done = (code: number) => {
        for (const signal of signals) process.off(signal, close);
        resolve(code);
      };
      server.close({ drainTimeoutMs: drain }).then(
        () => {
          if (drain) context.stdout.write(`${JSON.stringify({ event: "sandbox.closed" })}\n`);
          done(0);
        },
        () => done(1),
      );
    };
    for (const signal of signals) process.on(signal, close);
  });
  context.stdout.write(`${JSON.stringify({ event: "sandbox.listening", port: server.port })}\n`);
  return await running;
}

async function check(args: string[], context: ViteHubCliContext): Promise<number> {
  const values = parse(args, {
    driver: { type: "string" },
    host: { type: "string" },
    "host-key-file": { type: "string" },
    "identity-file": { type: "string" },
    "known-hosts-file": { type: "string" },
    port: { type: "string" },
    timeout: { type: "string" },
    user: { type: "string" },
  });
  if (!values) {
    context.stdout.write(
      `Usage: ${checkUsage}\n\nStart the provider Driver through the SSH runner and report its readiness. Codex reads CODEX_AUTH_JSON when set. Set CLIPROXY_URL and CLIPROXY_API_KEY to route either Driver through CLIProxyAPI.\n`,
    );
    return 0;
  }
  const { env } = context;
  const driver = option(values, "driver", env) ?? "codex";
  if (driver !== "codex" && driver !== "claude-code")
    throw viteHubErrorDiagnostics.VITE_HUB_SANDBOX_CLI_DRIVER_INVALID();
  const timeout = Number(option(values, "timeout", env) ?? 25_000);
  if (!Number.isInteger(timeout) || timeout < 1)
    throw viteHubErrorDiagnostics.VITE_HUB_SANDBOX_CLI_TIMEOUT_INVALID();
  assertFeaturePackages(["agent", "gateways", "sandboxTask"]);
  const [{ claudeCodeDriver, codexDriver, defineAgent }, { cliproxy }, { createAgentStatusReader }, { sshLaunch }] = await Promise.all([
    import("@vite-hub/agent"),
    import("@vite-hub/gateways"),
    import("@vite-hub/agent/server"),
    import("@vite-hub/sandbox/ssh"),
  ]);
  const gateway = env.CLIPROXY_URL?.trim()
    ? cliproxy({ url: env.CLIPROXY_URL, apiKey: env.CLIPROXY_API_KEY ?? "" })
    : undefined;
  const hostKeyFile = option(values, "host-key-file", env, "SSH_HOST_PUBLIC_KEY");
  const knownHostsFile = option(values, "known-hosts-file", env);
  const ssh = sshLaunch({
    forwardEnvironment: ["CODEX_AUTH_JSON"],
    connectRetryMs: 0,
    host: option(values, "host", env, "CRABBOX_STATIC_HOST") ?? "127.0.0.1",
    identityFile: required(values, "identity-file", env, "CRABBOX_SSH_KEY"),
    port: port(values, env),
    user: required(values, "user", env, "CRABBOX_STATIC_USER"),
    ...(hostKeyFile ? { hostKeyFile } : {}),
    ...(knownHostsFile ? { knownHostsFile } : {}),
  });
  const remoteProbe = String.raw`
umask 077
temporary_root=$TMPDIR
if [ -z "$temporary_root" ]; then temporary_root=/tmp; fi
workspace=$(mktemp -d "$temporary_root/vitehub-sandbox-check.XXXXXX") || exit 1
trap 'trap "" HUP INT TERM; rm -rf "$workspace"' EXIT
trap 'exit 1' HUP INT TERM
cd "$workspace" || exit 1
if [ -n "$CODEX_AUTH_JSON" ]; then
  mkdir "$workspace/codex" || exit 1
  printf '%s' "$CODEX_AUTH_JSON" > "$workspace/codex/auth.json" || exit 1
  printf '%s\n' 'cli_auth_credentials_store = "file"' > "$workspace/codex/config.toml" || exit 1
  export CODEX_HOME="$workspace/codex"
  unset CODEX_AUTH_JSON
fi
"$@"
`;
  const launch = (launchContext: Parameters<typeof ssh>[0]) => {
    const definition = ssh({ ...launchContext, command: "/bin/sh", cwd: "." });
    return {
      ...definition,
      args: [
        ...definition.args,
        "-c",
        remoteProbe,
        "vitehub-sandbox-check",
        driver === "codex" ? "codex" : "claude",
      ],
    };
  };
  const agent = defineAgent({
    name: "vitehub-sandbox-check",
    driver:
      driver === "codex"
        ? codexDriver({
            launch,
            env: { CODEX_AUTH_JSON: env.CODEX_AUTH_JSON },
            ...(gateway ? { gateway } : {}),
          })
        : claudeCodeDriver({ launch, ...(gateway ? { gateway } : {}) }),
  });
  const { authenticated, installed, readiness, reason } = await createAgentStatusReader({
    timeoutMs: timeout,
  })(agent, "vitehub-sandbox-check");
  context.stdout.write(
    `${JSON.stringify({ event: "sandbox.check", driver, readiness, installed, authenticated, reason })}\n`,
  );
  return installed === true && (authenticated !== undefined || (gateway !== undefined && readiness !== "unavailable")) ? 0 : 1;
}

async function status(args: string[], context: ViteHubCliContext): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    options: { driver: { type: "string" }, help: { type: "boolean", short: "h" }, json: { type: "boolean" } },
    strict: true,
    allowPositionals: true,
  });
  if (values.help) {
    context.stdout.write(
      `Usage: ${statusUsage}\n\nPrints what \`useSandbox(id).status()\` returns: the id, the driver, and the state of the ViteHub session.\nWithout --driver, it uses the Sandbox of the host, as \`useSandbox()\` does.\n`,
    );
    return 0;
  }
  const [id, extra] = positionals;
  const driver = sandboxDriverNames.find(name => name === values.driver);
  const problem = !id ? "Pass the id of the Sandbox." : extra ? `Unexpected argument: ${extra}` : values.driver !== undefined && !driver ? `Unknown driver: ${values.driver}` : undefined;
  if (problem) {
    context.stderr.write(`${problem}\nUsage: ${statusUsage}\n`);
    return 1;
  }
  assertFeaturePackages(["sandboxTask"]);
  const { useSandbox } = await import("@vite-hub/sandbox");
  const fail = (error: unknown) => {
    const code = typeof error === "object" && error !== null && "code" in error ? `${String(error.code)}: ` : "";
    context.stderr.write(`${code}${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  };
  let report: Awaited<ReturnType<SandboxHandle["status"]>>;
  try {
    report = await useSandbox(id, driver ? { driver } : {}).status();
  } catch (cause) {
    return fail(cause);
  }
  const [error, result] = report;
  if (error) return fail(error);
  context.stdout.write(values.json ? `${JSON.stringify(result, null, 2)}\n` : `id      ${result.id}\ndriver  ${result.driver}\nstate   ${result.state}\n`);
  return 0;
}

/** Commands that run inside a Sandbox runner container, without the project config. */
export function createSandboxCliNamespace(): ViteHubCliCommandNamespace {
  return {
    description: "Serve and check an SSH Sandbox runner, and print the status of a Sandbox. Does not load the project config.",
    features: [
      {
        description: "Serve authenticated SSH commands for provider Drivers.",
        name: "serve",
        run: serve,
        usage: serveUsage,
      },
      {
        description: "Check that a provider Driver starts through the SSH runner.",
        name: "check",
        run: check,
        usage: checkUsage,
      },
      {
        description: "Print the id, the driver, and the state of a Sandbox, as useSandbox(id).status() returns them.",
        name: "status",
        run: status,
        usage: statusUsage,
      },
    ],
    name: "sandbox",
  };
}
