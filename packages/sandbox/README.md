# @vite-hub/sandbox

[![npm version](https://img.shields.io/npm/v/@vite-hub/sandbox)](https://npmx.dev/package/@vite-hub/sandbox)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/sandbox)](https://npmx.dev/package/@vite-hub/sandbox)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/sandbox` owns portable execution for ViteHub. A project declares environment inputs, immutable Home files, writable Home state, and boot checks; a runtime Adapter turns that declaration into an inspectable preparation plan and opens active Sandbox sessions without exposing a provider SDK.

## Install

```sh
pnpm add vite-hub @vite-hub/sandbox
```

## Prepare a trusted-host Sandbox

The Sandbox below reads two secrets of the app's Server Env:

```ts
// vite.config.ts
import { env } from "@vite-hub/env/vite";
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({
    env: {
      server: {
        githubToken: env({ secret: true, source: env.source("GITHUB_TOKEN") }),
        codexAuthJson: env({ secret: true, source: env.source("CODEX_AUTH_JSON") }),
      },
    },
  })],
});
```

```ts
import { useSandbox } from "@vite-hub/sandbox";
import { useServerEnv } from "@vite-hub/env";

const sandbox = useSandbox("babysitter", {
  driver: { kind: "trusted-host", stateRoot: "/var/lib/vitehub/sandboxes" },
  checkout: {
    ref: "refs/pull/985/head",
    remote: "https://github.com/vite-hub/vitehub.git",
    sha: "0123456789abcdef0123456789abcdef01234567",
  },
  env: {
    GH_TOKEN: () => useServerEnv().githubToken.unseal(),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  },
  home: {
    files: {
      ".gitconfig": { from: ".vitehub/sandbox/gitconfig" },
      ".codex/config.toml": { from: ".vitehub/sandbox/codex.toml" },
    },
    state: {
      ".codex": {
        key: "babysitter/codex",
        seed: {
          "auth.json": {
            contents: () => useServerEnv().codexAuthJson.unseal(),
          },
        },
      },
    },
  },
  requires: [{ name: "GitHub CLI", command: "gh", args: ["auth", "status"] }, "pnpm"],
});
```

## Runtime API and contracts

User reference for `useSandbox()`, `sandbox.fs`, streaming, `exec()`, `spawn()`, signals, resume, snapshots, network policies, credentials, and hosted drivers lives in the docs:

- [Sandbox configuration](https://vitehub.dev/docs/sandbox/configure), [Commands](https://vitehub.dev/docs/sandbox/commands), [Files](https://vitehub.dev/docs/sandbox/files), [Hosts](https://vitehub.dev/docs/sandbox/hosts), and [Limits and errors](https://vitehub.dev/docs/sandbox/limits-and-errors)
- [Agent Sandboxes](https://vitehub.dev/docs/agents/sandboxes) (`checkout`, `cwd`, `home.files`, `home.state`, `requires`, and boot order)

Package contracts for runtimes and integrations:

- `sandbox.open()` opens the Sandbox now and returns the driver session, for integrations such as `useWorkspace(name).startSession({ host })`. `sandbox.plan()` returns what the driver prepares: runtime, workspace path, Home state, and toolchain. `sandbox.close()` closes that session too.
- A custom runtime implements `fs.readFile`, `fs.writeFile`, `fs.rm`, and optional `fs.rename` on its session. Binary file reads and writes, directory operations, recursive listing, removal, and command execution are required across runtimes. Long-running processes and exposed ports are explicit optional capabilities through `session.spawn` and `session.ports`. `close()` is idempotent, and every operation rejects after closure.
- `sandbox.open({ initialize })` runs initialization inside runtime preparation. If initialization fails, a runtime must tear down the session and roll back state created for that failed boot.
- Every Sandbox session receives a new private `HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, and `XDG_STATE_HOME`. `home.files` targets and state paths are relative POSIX paths below the materialized Home; a `from` source is relative to `cwd` (or the ViteHub process directory when `cwd` is omitted), and `contents` accepts text, bytes, or a `SandboxValue` callback.
- A `home.files` entry may live beneath a `home.state` target: the runtime attaches state first and projects the file afterward, so committed configuration wins on every boot while adjacent CLI-owned files remain writable. `{ kind: "trusted-host", stateRoot }` creates private children but does not change permissions on an existing caller-owned `stateRoot`.
- Core does not contain provider names or auth-file formats. Declare every executable and authentication check in `requires`.
- For `trusted-host` processes, `child.kill()` sends `SIGTERM`, then `SIGKILL` after a 250 ms grace period if needed, and on POSIX hosts terminates the process group including descendants. `child.kill(signal)` forwards the explicit signal without escalation. Every `trusted-host` command starts with `VITEHUB_SANDBOX_SESSION`; on Linux, closing the session also stops processes carrying it that left their process group (for example with `setsid`).
- For custom Cloudflare `getSandbox` stubs implementing `CloudflareSandboxStub`: `startProcess()` must expose stdin for `execStdin`; without `streamProcessLogs()`, spawned processes return full output after exit; `cancelExec(id)` must stop only the `exec` command started with that `id`; custom `getSandbox` cannot take `networkPolicy` (`SANDBOX_NETWORK_POLICY_INVALID` on invalid policies).
- On the built-in Cloudflare runtime, a Durable Object without a Container fails at once with `SANDBOX_CLOUDFLARE_CONTAINER_MISSING`. A Container that stops before it runs a command fails with `SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED`, and calls to that Sandbox then fail at once for 30 seconds. Neither code retries, and both keep their code across Durable Object RPC. Sessions with the same Sandbox ID share one Container and its files: `open()` does not delete the Home or workspace files of an earlier or concurrent session, and only a `checkout` empties the workspace first.
- `checkout` starts the process in a detached checkout. Normal Git commits work, and callers push explicitly with `git push origin HEAD:<branch>`. Use the source repository as `remote` for fork pull requests, and keep credentials in Sandbox `env` or Home, not in the remote URL.
- If Cloudflare Sandbox or Vercel cleanup fails, retry `session.close()`. The session rejects new operations after the first close attempt, and concurrent close calls wait for the same cleanup.

## Provision the project toolchain

See [Provision Node.js and the package manager](https://vitehub.dev/docs/agents/sandboxes#provision-nodejs-and-the-package-manager) for `toolchain` options and the Node.js and package manager resolution order.

If no Node.js pin matches, boot fails with `SANDBOX_R0147`. The Sandbox never falls back to a Node.js on `PATH`. Bun fails with `SANDBOX_R0149`.

The ViteHub process downloads official archives with `fetch`, verifies Node.js archives against `SHASUMS256.txt`, and verifies package managers against npm `dist.integrity` (sha512) and any `packageManager` hash. Yarn 2 and later use `@yarnpkg/cli-dist` (checked against `bin/yarn.js`), and a project `yarnPath` still takes effect. ViteHub does not use Corepack, nvm, or mise. On musl Linux, Node.js comes from `https://unofficial-builds.nodejs.org/download/release`. Set `VITEHUB_NODE_DIST_URL`, `VITEHUB_NODE_MUSL_DIST_URL`, or `VITEHUB_NPM_REGISTRY_URL` in the ViteHub process to use a mirror.

Without `checkout`, pins come from `cwd` (or the ViteHub process directory when `cwd` is omitted), and `sandbox.plan.toolchain` lists them. A `checkout` Sandbox reads them at each boot, so its plan reports `source: "checkout"`. An open session reports the exact versions in `session.toolchain`.

| Runtime | Toolchain location |
| --- | --- |
| `trusted-host` | `<stateRoot>/toolchains`, or `$XDG_CACHE_HOME/vitehub/toolchains` without `stateRoot`. Shared by sessions and processes; a lock makes concurrent sessions download each version once. |
| `crabbox` | The same layout on the target, under the target user's cache when `stateRoot` is not set. Archives travel through the Crabbox copy transport. |
| `cloudflare`, `vercel` | `$HOME/.cache/vitehub/toolchains` in the Sandbox, for one session. An image `node` with the exact resolved version is used as is. |

Cache entries are content-addressed and read-only once published. Global installs such as `npm install -g` cannot write into them. To clear a cache, run `chmod -R u+w <cache> && rm -rf <cache>`. Installation uses `sh`, `tar` with gzip, `mktemp`, and `base64` on the target. The first boot of a version needs network access from the ViteHub process; an exact pin that is already cached boots without it. Custom runtimes do not provision toolchains, and boot fails with `SANDBOX_R0156` when one declares `toolchain`. Windows hosts are not supported.

## Run through Crabbox

See [Choose a runtime](https://vitehub.dev/docs/agents/sandboxes#choose-a-runtime) for Crabbox configuration.

Crabbox materializes the same declaration on the target before requirement checks. Resolved material travels through Crabbox's protected stdin channel rather than command arguments. The private Home and writable state stay outside Workspace synchronization. An authoritative `cwd` is synchronized back; a disposable `checkout` remains target-local and is deleted with the Sandbox session.

Crabbox requires either `cwd` or `checkout` and targets Linux/POSIX Static SSH hosts. `stateRoot` is an absolute path on the target. File reads and writes use Crabbox's resolved SSH copy transport. Port URLs wait for and reuse one loopback-only Crabbox tunnel per port by default, and session teardown stops those tunnels. Use `network: "direct"` only when the target shares the ViteHub process loopback namespace.

Commands must remain owned by their Sandbox session. ViteHub adds the reserved `VITEHUB_SANDBOX_SESSION` environment marker to commands and reclaims marked processes on the SSH target when the session closes, including children adopted by supervisors. Commands cannot override this marker through the `env` option. Supervisors that launch replacement processes must preserve it.

The marker is read from each process's environment at launch. A process that starts with the marker remains owned by that Sandbox, even if it later changes its environment. A process started without the marker is not owned by that Sandbox, even if it references the Sandbox directory. This cleanup does not add process isolation.

## Run in a caged container

See [Caged containers with the container runtime](https://vitehub.dev/docs/sandbox/providers#caged-containers-with-the-container-runtime) for configuration, Docker daemon requirements, and network policy rules.

Runtime details and invariants:

- With `networkPolicy: { allow }` or `credentials`, a pinned `mitmproxy/mitmproxy` broker container is the only exit (HTTP and HTTPS only; raw TCP tunnels are rejected). `"deny-all"` takes no credentials. The Sandbox has no `NET_RAW` capability.
- Credential values resolve on the ViteHub host for each session and reach only the broker through the Docker CLI environment (never on a command line). The Sandbox gets `vitehub-<NAME>-<random>` in each variable. A placeholder in a URL, over HTTP, to another host, or from an earlier session gets a `403` with a `SANDBOX_BROKER_B00x` code. The broker logs each request as a JSON line without query strings (`docker logs`). The CA private key stays in the broker.
- Home is `/vitehub/home` and the workspace is `/vitehub/workspace`. Relative file paths are relative to the workspace. `spawn` forwards input only with `stdin: true`. `kill()` signals the process group in the container. Closing the session removes both containers and the network.
- Each Docker object carries `dev.vitehub.sandbox` and `dev.vitehub.sandbox.owner` (host name and ViteHub server PID). When a process stops before closing its sessions, the first session of the next process on the same host removes containers and networks of dead processes (`docker ps -a --filter label=dev.vitehub.sandbox` finds the rest).
- When the image has Corepack, setup runs `corepack enable`. `cpu` (vCPUs), `memory` (MiB), and `pidsLimit` (default 4096) map to `docker run` limits; `user` selects another image user, and `docker` selects another Docker CLI.

## Bring a custom runtime

A `runtime` can also be an object with `name`, `prepare(input)` and `open(input, options)`. Set `network: "direct"` only when its sessions reach the ViteHub process loopback services, for example through SSH reverse tunnels. Agents then pass host Capability tools into the Sandbox. A session may implement `importWorkspace(checkout, signal)` and `refreshDependencies(checkout, signal)` to replace the generic working-tree copy and the publishing of host-installed dependencies. Use them when the runtime can transfer or install faster on its own host.

## Security boundary

A Sandbox isolates Home, configuration, and declared process environment from ambient machine state. It does not necessarily isolate the filesystem, network, installed executables, or trusted project code; the complete normalized provider declaration is `sandbox.plan.executionAuthority` and is copied unchanged onto every opened session. Dimensions the provider cannot establish remain `unknown`. The built-in `cloudflare` and `vercel` runtimes report `network` from `networkPolicy`: `"unrestricted"` by default, `"none"` for `"deny-all"`, and `"restricted"` for an allowlist. With a custom Cloudflare `getSandbox`, `network` stays `unknown`. Use `"trusted-host"` only when the Agent may act with the host user's authority, and use an isolated Sandbox runtime such as `vercel`, `cloudflare`, or `container` for untrusted code.

Resolved environment values, file contents, state keys, and physical Home paths are excluded from `sandbox.plan`; `sandbox.plan.home.state` lists declared target paths with opaque stable identities. Requirement failures discard command output, while every process inside the Sandbox remains trusted and can still read or log its credentials. Stable preparation identity uses declaration targets and state keys, never secret values or temporary paths.

Sandbox does not own Workspace snapshots, diffs, or commits. Workspace materializes those files through `SandboxSession.fs`, while Sandbox remains responsible for execution and lifecycle.


## Trusted SSH command transport

`@vite-hub/sandbox/ssh` exports `sshLaunch` for Agent provider launch callbacks and `serveSsh` for a trusted sidecar. The client requires Node and OpenSSH. The server requires the optional `ssh2` peer.

```ts
import { sshLaunch } from "@vite-hub/sandbox/ssh"

const launch = sshLaunch({
  host: "127.0.0.1",
  port: 2222,
  user: "agent",
  identityFile: "/ssh/id_ed25519",
  hostKeyFile: "/ssh/ssh_host_ed25519_key.pub",
})
// Pass launch to driver.launch in an Agent Definition.
```

The target must expose the same working-directory and credential paths, for example through a shared sidecar volume. Host keys are verified. Environment names come from the resolved provider launch context; values travel through SSH environment requests. An explicit `forwardEnvironment` narrows the list while retaining framework-required names. `serveSsh` accepts valid environment names from authenticated clients unless `acceptEnvironment` restricts them. It runs each command with `/bin/sh -c`, not a login shell, so a profile cannot replace the forwarded `PATH`.

A sidecar that is still starting refuses connections. `sshLaunch` connects again for up to `connectRetryMs` (30 seconds by default) while the SSH port refuses connections, so a provider probe or launch right after a pod restart waits for the sidecar. Authentication, host key, and command failures are not retried. Set `connectRetryMs: 0` to fail on the first refused connection.

The launch command includes a cancellable `prepare` callback. Agent Drivers await it before starting provider probe deadlines, for both Codex and Claude. It runs a separate `/bin/true` connection check; direct process consumers can await it before starting their own deadline. OpenSSH local diagnostics are kept separate from remote stderr so a command that starts another failing SSH client is never repeated.

The `vite-hub` distribution also exposes this module as `vite-hub/sandbox/ssh`, and `vitehub sandbox serve` and `vitehub sandbox check` run the server and a Driver readiness check without a project config. See the [CLI reference](https://vitehub.dev/docs/cli/commands).

This transport grants arbitrary command execution as the configured user. It is not a sandbox and does not synchronize Workspace files. Server shutdown closes connections and stops supervised process groups. When a command ends, the server stops its process group. On Linux it also stops the processes that the command started outside that group, for example with `setsid`. It finds them by the `VITEHUB_SSH_COMMAND` environment variable. `close({ drainTimeoutMs })` stops new connections at once and waits up to `drainTimeoutMs` for open connections to close before it ends them, so a stopping container can let running commands finish. `connections` counts the open connections. `vitehub sandbox serve --drain-timeout <ms>` uses this on SIGTERM and SIGINT.

## Sandbox Tasks

A Sandbox Task is one job that runs inside one Sandbox. `@vite-hub/sandbox/task` runs a discovered Sandbox Task Definition inside a provider-backed Sandbox. It owns discovery, package staging, typed invocation, timeouts, and result transport. The rest of this package owns the Sandbox: the execution environment and its isolation.

Apps install [`vite-hub`](https://vitehub.dev/docs/getting-started/installation), turn Sandbox Tasks on with `vitehub({ sandbox: { tasks } })`, and import APIs such as `useSandboxTask` from `vite-hub/sandbox/task`. Import `@vite-hub/sandbox/task` directly in a library. `@vite-hub/sandbox/task/vite` exports `hubSandboxTask()`, the plugin that `vitehub({ sandbox: { tasks } })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

See the docs for Sandbox Task setup, drivers, transfer limits, timeouts, and security:

- [Sandbox Tasks](https://vitehub.dev/docs/sandbox/tasks) (`useSandboxTask()`, `defineSandboxTask()`, `check()`, `onOutput`, reuse, and warm snapshots)
- [Sandbox configuration](https://vitehub.dev/docs/sandbox/configure#sandbox-task-packages) (package projects, free-form Definitions, and [transfer limits](https://vitehub.dev/docs/sandbox/configure#transfer-limits))
- [Sandbox hosts](https://vitehub.dev/docs/sandbox/hosts#drivers) (Docker in dev and on Node, Vercel, Cloudflare, size, and network policy)
- [Sandbox limits and errors](https://vitehub.dev/docs/sandbox/limits-and-errors#sandbox-task-errors-and-limits) (timeouts, cleanup failures, error responses, Cloudflare retries, and production checks)
- [Sandbox execution and security model](https://vitehub.dev/docs/agents/sandboxes), [Runtime and host support](https://vitehub.dev/docs/hosts/support-matrix), and [ViteHub security policy](https://github.com/vite-hub/vitehub/blob/main/SECURITY.md)
