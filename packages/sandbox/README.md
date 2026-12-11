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

`useSandbox(id?, options?)` returns one handle on every host. The driver comes from the `driver` option, from `vitehub({ sandbox: { driver } })`, or from the host: a Cloudflare `SANDBOX` binding or Vercel. Every operation returns an `[error, data]` tuple:

```ts
import { useSandbox } from "@vite-hub/sandbox";

const sandbox = useSandbox("build", {
  driver: "trusted-host",
  env: { PROJECT_ENV: "test" },
  requires: ["node", "pnpm"],
});

console.log(sandbox.driver, sandbox.capabilities);

try {
  await sandbox.fs.writeFile("workspace/input.bin", new Uint8Array([0, 1, 255]));
  const [error, result] = await sandbox.exec("node", ["workspace/run.mjs"], { timeout: "30s" });
  if (error) throw error;
  if (result.exitCode !== 0) throw new Error(result.stderr);
} finally {
  await sandbox.close();
}
```

`sandbox.fs` has the file methods of `@vite-hub/runtime/execution`: `readFile`, `writeFile`, `appendFile`, `stat`, `exists`, `list`, `mkdir`, `rm`, `rename`, and `copyFile`. `readFile` returns text, bytes with `{ encoding: "binary" }`, or a `ReadableStream` with `{ encoding: "stream" }`. `writeFile` takes text, bytes, or a `ReadableStream`. Neither side holds the whole file in memory. The stream form of `readFile` reads the file in chunks of 384 KiB, one command for each chunk, only when you read the stream, so a slow reader never fills a process output buffer. The stream form of `writeFile` sends the file to the stdin of a process in the Sandbox, so it needs `capabilities.spawn`:

```ts fragment
const [error, stream] = await sandbox.fs.readFile("dist/app.tar", { encoding: "stream" });
if (error) throw error;
await sandbox.fs.writeFile("backup/app.tar", stream, { recursive: true });
```

A custom runtime implements the same names on its session: `fs.readFile`, `fs.writeFile`, `fs.rm`, and the optional `fs.rename`.

An operation that the driver cannot do returns `SANDBOX_OPERATION_UNSUPPORTED` with `error.data.reason`. Read `sandbox.capabilities`, or `vitehub inspect capabilities --json`, before you call it.

Set the driver for the whole app in `vite.config.ts` with `vitehub({ sandbox: { driver: "vercel" } })`. The value is a driver name or a built-in driver with plain options, such as `{ kind: "container", image: "node:24-bookworm" }`. Set `cpu`, `memory`, `networkPolicy`, and `credentials` in the `useSandbox()` options.

`sandbox.open()` opens the Sandbox now and returns the session of the driver, for code that drives it directly, such as `useWorkspace(name).startSession({ host })`. `sandbox.plan()` returns what the driver prepares: the runtime, the workspace path, the Home state, and the toolchain. `sandbox.close()` closes that session too.

Binary file reads and writes, directory operations, recursive listing, removal, and command execution are required across runtimes. Long-running processes and exposed ports are explicit optional capabilities through `session.spawn` and `session.ports`. `close()` is idempotent, and every operation rejects after closure.

`exec()` does not leave stdin open for interactive input. Without `stdin`, built-in runtimes start the command with empty input. To send input, pass text or bytes: `session.exec("wc", ["-l"], { stdin: "a\nb\n" })`. Trusted-host, container, Vercel, and the built-in Cloudflare runtime write the input and close stdin. Built-in sessions that cannot forward input, such as Crabbox, throw `SANDBOX_OPERATION_UNSUPPORTED` with `data.operation` set to `execStdin`. A custom Cloudflare `getSandbox` stub needs a `startProcess()` that exposes stdin. Other custom runtimes implement input in their own `session.exec()`.

Spawned `vercel` processes stream `stdout` and `stderr` while they run. Consume both streams concurrently, or cancel unused output. Each channel buffers up to 1 MiB; if a log entry would exceed that limit, that stream errors with `SANDBOX_R0159` and discards its queued and subsequent output. The other channel continues streaming. Cancelling both channels stops log streaming without killing the process.

Spawned `cloudflare` processes stream `stdout` and `stderr` through `streamProcessLogs()` with the same 1 MiB per-channel limit and `SANDBOX_R0159` error. A custom `getSandbox` stub without `streamProcessLogs()` returns each channel's full output after the process exits. The built-in Durable Object starts each spawned command in its own process group with bash job control, and `child.kill()`, a `timeout`, or an aborted `signal` signals that whole group, so child processes stop too.

For trusted-host processes, `child.kill()` sends `SIGTERM`, then sends `SIGKILL` after a 250 ms grace period if needed. On POSIX hosts it terminates the process group, including descendants. `child.kill(signal)` forwards the explicit signal and waits for the process to finish without automatic escalation. Every trusted-host command starts with the `VITEHUB_SANDBOX_SESSION` environment variable. On Linux, closing the session also stops the processes that have it and left their process group, for example with `setsid`.

A `timeout` or an aborted `signal` stops only that command, on every runtime. The Sandbox and its other processes keep running. `exec()` rejects with the abort reason. For `spawn()`, the runtime kills the process and `wait()` rejects with the abort reason.

`child.kill(signal)` sends the signal that you name, or rejects. The `vercel` runtime sends `SIGHUP`, `SIGINT`, `SIGQUIT`, `SIGKILL`, `SIGTERM`, `SIGCONT`, `SIGSTOP`, or a signal number. The `cloudflare` runtime sends `SIGALRM`, `SIGHUP`, `SIGINT`, `SIGKILL`, `SIGQUIT`, `SIGTERM`, `SIGUSR1`, `SIGUSR2`, or a signal number. The `crabbox` runtime sends only `SIGTERM`. Other signals reject with `SANDBOX_R0165`.

A spawned `SandboxProcess` can also expose `stdin` as a `WritableStream<Uint8Array>`. The `trusted-host` and `crabbox` runtimes always forward it to the process. The `vercel` runtime forwards it only when you pass `stdin: true`, because a command that reads its input then waits until you close the writer. Close the writer to end the process input. Runtimes that cannot forward input leave `stdin` undefined:

```ts fragment
const child = await session.spawn!("node", ["workspace/filter.mjs"], { stdin: true });
const writer = child.stdin?.getWriter();
if (!writer) throw new Error("This Sandbox runtime does not forward process input.");
await writer.write(new TextEncoder().encode("input\n"));
await writer.close();
console.log(await new Response(child.stdout).text(), await child.wait());
```

Hosted runtimes use tagged values from the same root API:

```ts
import { useSandbox } from "@vite-hub/sandbox";
import type { CloudflareDurableObjectNamespace } from "@vite-hub/sandbox/drivers/cloudflare";

// `namespace` is the Durable Object binding of the Worker, such as `env.SANDBOX`.
export function openHostedSandboxes(namespace: CloudflareDurableObjectNamespace) {
  const cloudflare = useSandbox("cloudflare", { driver: { kind: "cloudflare", namespace } });
  const vercel = useSandbox("vercel", { driver: { kind: "vercel", ports: [3000] } });
  return { cloudflare, vercel };
}
```

Use `driver: "vercel"` for the default Vercel Sandbox configuration. Cloudflare remains tag-only because its Durable Objects namespace is required. The Vercel runtime imports `@vercel/sandbox`. Install it in the app, and the server build includes it.

The Cloudflare runtime talks to the Sandbox Durable Object that the ViteHub Cloudflare host integration generates. That class starts the Container with the Workers Container API, uses `Files` from `@cloudflare/sandbox` 1.x, preserves Durable Object idle reuse, and the runtime bounds each transport operation with a deadline. It retries only operations that are safe to repeat, such as file reads and full file writes, when Cloudflare marks the error `retryable`. It retries a command or a new process only when the Container was not ready to receive it; other errors keep the Cloudflare flag in `error.retryable`. A Durable Object without a Container fails at once with `SANDBOX_CLOUDFLARE_CONTAINER_MISSING`. A Container that stops before it runs a command fails with `SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED`, and calls to that Sandbox then fail at once for 30 seconds. Neither code retries, and both keep their code across Durable Object RPC. A Sandbox Task reports them as `SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING` and `SANDBOX_TASK_CLOUDFLARE_CONTAINER_START_FAILED`. Sessions with the same Sandbox ID share one Container and its files. `open()` does not delete the Home or workspace files of an earlier or concurrent session; only a `checkout` empties the workspace first. A new Container starts with no files. Pass `getSandbox` to use another Durable Object that implements `CloudflareSandboxStub`. Its `cancelExec(id)` must stop the `exec` command that was started with that `id`, and nothing else. The Vercel runtime exposes only the ports declared when the microVM is created. Both reject host `cwd`; materialize a Workspace into their working tree instead.

Both hosted runtimes take the same `networkPolicy` option for outbound traffic:

```ts
import { useSandbox } from "@vite-hub/sandbox";
import type { CloudflareDurableObjectNamespace } from "@vite-hub/sandbox/drivers/cloudflare";

export function openRestrictedSandbox(namespace: CloudflareDurableObjectNamespace) {
  return useSandbox("restricted", {
    driver: { kind: "cloudflare", namespace },
    networkPolicy: { allow: ["registry.npmjs.org", "*.github.com"] },
  });
}
```

| Value | Outbound traffic | `executionAuthority.network` |
| --- | --- | --- |
| `"allow-all"` (default) | All traffic. | `"unrestricted"` |
| `"deny-all"` | No traffic. | `"none"` |
| `{ allow: [...] }` | HTTP and HTTPS to the listed hostnames only. Other hosts and protocols fail. | `"restricted"` |

`"*.example.com"` matches subdomains of `example.com`, not `example.com` itself. Vercel matches HTTPS hosts by TLS SNI and does not decrypt the traffic. Vercel also takes `subnets` and its other policy forms. On Cloudflare, the generated Worker exports a `SandboxOutbound` entrypoint, and Cloudflare sends HTTP on port 80 and HTTPS on port 443 to an allowed host through it. The entrypoint checks the request host against the list again, because a command can send a `Host` header that differs from the TLS server name. It answers 403 for other hosts. Cloudflare decrypts that HTTPS traffic and signs it again with its own CA. ViteHub sets `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`, and `GIT_SSL_CAINFO` on every command, so Node.js, curl, Python requests, and Git trust that CA. Names of other hosts do not resolve. The Cloudflare list takes at most 64 hostnames and no IP addresses. The Worker needs a `compatibility_date` of `2025-11-17` or later.

Cloudflare applies the policy when the Container starts, so each Sandbox ID has one policy at a time, not each container class. When a Sandbox ID that runs opens with another policy, ViteHub stops its Container and the next command starts a new one with the new policy. Files and processes in the old Container are lost. A custom `getSandbox` starts its own Container, so it cannot take `networkPolicy`. An invalid policy throws `SANDBOX_NETWORK_POLICY_INVALID`.

If Cloudflare Sandbox or Vercel cleanup fails, retry `session.close()`. The session rejects new operations after the first close attempt. Concurrent close calls wait for the same cleanup.

`sandbox.open({ initialize })` runs initialization inside runtime preparation. If initialization fails, a runtime must tear down the session and roll back state created for that failed boot.

`checkout` gives each invocation a disposable real Git repository at the exact requested commit. The runtime fetches `ref` from `remote`, verifies the resulting commit against the full `sha`, and starts the process in a detached checkout. Normal Git commits work, and callers can push explicitly with `git push origin HEAD:<branch>`. Use the source repository as `remote` for fork pull requests, and keep credentials in Sandbox `env` or Home rather than embedding them in the remote URL.

`checkout` and `cwd` are mutually exclusive. Use `cwd` for a caller-owned authoritative directory; use `checkout` when the Sandbox should create, isolate, and delete the working tree. Git is an implicit checkout requirement and is included in resolved Sandbox metadata.

Every Sandbox session receives a new private `HOME` plus `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, and `XDG_STATE_HOME`. The runtime starts from a small operational environment allowlist, applies the declared `env`, attaches writable state, materializes files, and runs requirements before the process starts. Missing declarations fail boot; the host Home and undeclared credential variables cannot satisfy them.

`home.files` targets and state paths are relative POSIX paths below the materialized Home. A `from` source is relative to `cwd`, or the ViteHub process directory when `cwd` is omitted. Files with `contents` accept text, bytes, or a `SandboxValue` callback. Every declared value is required.

The project may commit declarations, non-secret files, and ciphertext. Resolve plaintext through Server Env or another runtime capability. Do not commit plaintext credentials or the capability that decrypts committed ciphertext.

## Resume and snapshot a Sandbox

`capabilities.resume` tells if the host keeps a Sandbox by its id. On Vercel and Cloudflare, `close()` keeps a Sandbox that has an id, and `useSandbox(id)` reaches it and its files again. `destroy()` deletes it. A Sandbox without an id is deleted when it closes, as on every other driver.

```ts
import { useSandbox } from "@vite-hub/sandbox";

const first = useSandbox("review-985", { driver: "vercel" });
await first.fs.writeFile("notes.txt", "step 1 done");
await first.close();

const again = useSandbox("review-985", { driver: "vercel" });
const [error, notes] = await again.fs.readFile("notes.txt");
await again.destroy();
```

On Vercel, `useSandbox(id)` opens a persistent Sandbox named `id`, and `close()` stops it. Vercel saves its files when it stops. On Cloudflare, the id names the Durable Object, and `close()` leaves the Container to sleep after `sleepAfter`. A Container that sleeps starts again with no files. With a `checkout`, each open checks out the workspace again on both hosts.

`capabilities.snapshot` tells if `snapshot()` can save the files. Only Vercel can. `snapshot()` stops the Sandbox and returns `{ id }`. Pass it to `useSandbox(undefined, { snapshot: id })` to start a new Sandbox from those files. `expiration`, such as `"7d"`, deletes the snapshot after that time. Other drivers return `SANDBOX_OPERATION_UNSUPPORTED` with the reason, and a failure of the host returns `SANDBOX_OPERATION_FAILED`.

## Separate files from state

`home.files` is rebuilt at every boot and never becomes authoritative runtime state. Use it for `.gitconfig`, Codex configuration, arbitrary CLI settings, and immutable credential files.

`home.state` attaches an opaque writable directory from the runtime's protected `stateRoot`. Its `key` is a stable project-owned identity. The runtime resolves `seed` only when that state directory does not exist, so a refreshed OAuth file is never replaced by stale bootstrap data. Sessions sharing a state key are serialized until the owning session stops its processes and releases the lease.

A file may live beneath a state target. The runtime attaches state first and projects the file afterward, so committed configuration wins on every boot while adjacent CLI-owned files remain writable.

`{ kind: "trusted-host", stateRoot }` requires a durable local path whenever state is declared. Keep it outside the checkout, workspace, build context, cache, and artifact directories. The runtime creates private children but does not change permissions on an existing caller-owned root.

## Use generic requirement checks

A string requirement checks that an executable exists on `PATH`. An object supplies a fixed command and argv after the Sandbox is prepared, without parsing a project-supplied shell command:

```ts
requires: [
  "git",
  { name: "GitHub CLI", command: "gh", args: ["auth", "status"] },
  { name: "Acme CLI", command: "acme", args: ["auth", "status"] },
];
```

Core does not contain provider names or auth-file formats. Declare every executable and authentication check required by the process that will run in the Sandbox.

Requirement names, commands, and argv are inspectable declaration metadata. They verify or select executables, but they do not restrict filesystem access, network egress, inherited credentials, or child processes. Inspect `sandbox.plan.executionAuthority` for those boundaries, and keep credentials in `env` or Home files rather than arguments.

## Provision the project toolchain

A Sandbox does not assume that Node.js, npm, pnpm, Yarn, or Corepack exist on the host or image. Declare `toolchain` and the Sandbox installs the versions that the project pins:

```ts fragment
const sandbox = useSandbox("project", {
  driver: { kind: "trusted-host", stateRoot: "/var/lib/vitehub/sandboxes" },
  checkout: { ref, remote, sha },
  toolchain: "project",
});
```

`"project"` is short for `{ node: "project", packageManager: "project" }`. The object form accepts:

| Option | Values |
| --- | --- |
| `node` | `"project"` (default), or a version, range, or alias such as `"22.11.0"`, `"22"`, `"^22.11.0"`, or `"lts/*"` |
| `packageManager` | `"project"` (default), `false` for the npm bundled with Node.js, or `name@version` such as `"pnpm@10.2.0"` |
| `fallbackNode` | A Node.js version, range, or alias used when the project pins none |

The first match selects Node.js:

1. `package.json` `devEngines.runtime`, the entry named `node` (object or array)
2. `.node-version`
3. `.nvmrc`
4. `package.json` `volta.node`
5. `package.json` `engines.node`
6. `toolchain.fallbackNode`

If none matches, boot fails with `SANDBOX_R0147`. The Sandbox never falls back to a Node.js that happens to be on `PATH`. A range or alias such as `lts/*`, `lts/iron`, or `node` resolves to the highest matching release in the distribution `index.json`. The package manager comes from `package.json` `packageManager` (`pnpm@x.y.z`, `yarn@x.y.z`, or `npm@x.y.z`, with an optional `+sha512.<hex>` hash) or `devEngines.packageManager`. Without either, the project uses the npm bundled with Node.js. Bun fails with `SANDBOX_R0149`.

The ViteHub process downloads official archives with `fetch`. Node.js archives must match `SHASUMS256.txt` from the same distribution. Package managers come from the npm registry and must match its `dist.integrity` (sha512) and, when present, the `packageManager` hash. Yarn 2 and later use `@yarnpkg/cli-dist`; their `packageManager` hash is checked against its `bin/yarn.js`, as Corepack does. A project `yarnPath` still takes effect. ViteHub does not use Corepack, nvm, or mise. On musl Linux, Node.js comes from `https://unofficial-builds.nodejs.org/download/release`. Set `VITEHUB_NODE_DIST_URL`, `VITEHUB_NODE_MUSL_DIST_URL`, or `VITEHUB_NPM_REGISTRY_URL` in the ViteHub process to use a mirror.

The runtime provisions after it materializes the checkout and before requirement checks. It puts the package manager and Node.js `bin` directories first on the Sandbox `PATH`, adds `node` and the package manager to the requirements, and then checks `node -v` and `<package manager> --version` with the Sandbox environment. Without `checkout`, pins come from `cwd`, or the ViteHub process directory when `cwd` is omitted, and `sandbox.plan.toolchain` lists them. A `checkout` Sandbox reads them from the checkout at each boot, so its plan reports `source: "checkout"`. An open session reports the exact versions in `session.toolchain`.

| Runtime | Toolchain location |
| --- | --- |
| `trusted-host` | `<stateRoot>/toolchains`, or `$XDG_CACHE_HOME/vitehub/toolchains` without `stateRoot`. Shared by sessions and processes; a lock makes concurrent sessions download each version once. |
| `crabbox` | The same layout on the target, under the target user's cache when `stateRoot` is not set. Archives travel through the Crabbox copy transport. |
| `cloudflare`, `vercel` | `$HOME/.cache/vitehub/toolchains` in the Sandbox, for one session. An image `node` with the exact resolved version is used as is. |

Cache entries are content-addressed and read-only once published. Global installs such as `npm install -g` cannot write into them. To clear a cache, run `chmod -R u+w <cache> && rm -rf <cache>`. Installation uses `sh`, `tar` with gzip, `mktemp`, and `base64` on the target. The first boot of a version needs network access from the ViteHub process; an exact pin that is already cached boots without it. Custom runtimes do not provision toolchains, and boot fails with `SANDBOX_R0156` when one declares `toolchain`. Windows hosts are not supported.

## Run through Crabbox

```ts fragment
sandbox: {
  runtime: {
    kind: "crabbox",
    profile: "babysitter",
    stateRoot: "/var/lib/vitehub/sandboxes",
  },
  checkout: {
    ref: ({ input }) => input.options?.ref,
    remote: ({ input }) => input.options?.remote,
    sha: ({ input }) => input.options?.sha,
  },
  env: {
    GH_TOKEN: () => useServerEnv().githubToken.unseal(),
  },
  home: {
    files: {
      ".gitconfig": { from: ".vitehub/sandbox/gitconfig" },
    },
  },
}
```

Crabbox materializes the same declaration on the target before requirement checks. Resolved material travels through Crabbox's protected stdin channel rather than command arguments. The private Home and writable state stay outside Workspace synchronization. An authoritative `cwd` is synchronized back; a disposable `checkout` remains target-local and is deleted with the Sandbox session.

Crabbox requires either `cwd` or `checkout` and targets Linux/POSIX Static SSH hosts. `stateRoot` is an absolute path on the target. File reads and writes use Crabbox's resolved SSH copy transport. Port URLs wait for and reuse one loopback-only Crabbox tunnel per port by default, and session teardown stops those tunnels. Use `network: "direct"` only when the target shares the ViteHub process loopback namespace.

Commands must remain owned by their Sandbox session. ViteHub adds the reserved `VITEHUB_SANDBOX_SESSION` environment marker to commands and reclaims marked processes on the SSH target when the session closes, including children adopted by supervisors. Commands cannot override this marker through the `env` option. Supervisors that launch replacement processes must preserve it.

The marker is read from each process's environment at launch. A process that starts with the marker remains owned by that Sandbox, even if it later changes its environment. A process started without the marker is not owned by that Sandbox, even if it references the Sandbox directory. This cleanup does not add process isolation.

## Run in a caged container

```ts fragment
sandbox: {
  runtime: {
    kind: "container",
    image: "node:24-bookworm",
    networkPolicy: { allow: ["registry.npmjs.org"] },
    credentials: {
      GH_TOKEN: { hosts: ["api.github.com", "github.com"], value: () => useServerEnv().githubToken.unseal() },
    },
    memory: 4096,
  },
  checkout: { ref, remote, sha },
}
```

Each session starts a new container on its own Docker network, through the Docker CLI of the ViteHub process. Without `networkPolicy` or with `"deny-all"`, the container has no network exit. With `networkPolicy: { allow }` or `credentials`, a broker container (`mitmproxy/mitmproxy`, pinned) is the only exit, for HTTP and HTTPS only. The broker refuses hosts outside the allowlist at `CONNECT` time and for each request; credential hosts are always allowed. An allowlist with `"*"` opens the broker to every HTTP and HTTPS host. With `"allow-all"` and no credentials, the container has no broker or proxy and can use any protocol or port, including to the Docker host. With `"allow-all"` and credentials, the broker is the exit for every host. `"deny-all"` takes no credentials.

The Docker daemon must be Docker Engine 28 or newer. Unless the container has `"allow-all"` and no credentials, it must be rootful Docker Engine on native Linux. The isolated bridge has no host address, and the Sandbox has no `NET_RAW` capability. This blocks direct access to host services. Docker Desktop, OrbStack, WSL, and rootless Docker have additional host routes outside this boundary, so these policies are rejected there before resources are created. Only `"allow-all"` without credentials runs on those daemons. Without a reachable daemon or a `docker` CLI, `open()` fails with `SANDBOX_DOCKER_UNAVAILABLE`. The CLI may use a remote native Linux daemon. Host patterns without a port allow only port 443; use `host:port` for another HTTP or HTTPS port. The broker rejects raw TCP tunnels.

Credential values resolve on the ViteHub host for each session and reach only the broker, through the Docker CLI environment. They are never on a command line. The Sandbox gets `vitehub-<NAME>-<random>` in each credential variable. The broker replaces it only in HTTPS request headers, including Basic authentication, to a host that the credential lists. A placeholder in a URL, over HTTP, to another host, or from an earlier session gets a `403` with a `SANDBOX_BROKER_B00x` code. The broker logs each request as a JSON line, without query strings. Read them with `docker logs`.

The Sandbox trusts the broker certificate through `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `GIT_SSL_CAINFO`, `CURL_CA_BUNDLE`, and `REQUESTS_CA_BUNDLE`, and uses `HTTPS_PROXY`, `HTTP_PROXY`, and `NODE_USE_ENV_PROXY=1`. The CA private key stays in the broker. Home is `/vitehub/home` and the workspace is `/vitehub/workspace`. Relative file paths are relative to the workspace. `spawn` forwards input only with `stdin: true`. `kill()` signals the process group in the container. Closing the session removes both containers and the network. Each Docker object has the `dev.vitehub.sandbox` label and a `dev.vitehub.sandbox.owner` label with the host name and process of the ViteHub server. When a process is killed before it closes its sessions, such as a stopped `vite dev`, the first session of the next process on the same host removes the containers and networks of dead processes. `docker ps -a --filter label=dev.vitehub.sandbox` finds the rest.

The image needs `sh`, coreutils, GNU `find`, and `git` for a checkout. When the image has Corepack, setup runs `corepack enable`, so `pnpm` and `yarn` work. The runtime has no ports, no `cwd` mount, and no durable Home state. `cpu` (vCPUs), `memory` (MiB), and `pidsLimit` (default 4096) map to the `docker run` limits, and `user` runs commands as another image user. `docker` selects another Docker CLI.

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

### Install

Install Sandbox, TypeScript, Vite, and the Sandbox provider used by your deployment. Sandbox Tasks read their Definitions with TypeScript at build time. This first run uses Vercel Sandbox:

```sh
pnpm add vite-hub @vite-hub/sandbox typescript @vercel/sandbox vite
```

Sandbox Task requires Node.js 24.15 or newer. The Vercel provider accepts `@vercel/sandbox` 3.9 and 4. Vercel execution also requires a Vercel project with Sandbox access. On Vercel, the deployment's OIDC token signs in. Anywhere else, set `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, and `VERCEL_PROJECT_ID`, or run `npx vercel link` and `npx vercel env pull` and load `.env.local`. A build that finds no credentials prints `SANDBOX_TASK_VERCEL_CREDENTIALS_NOT_AT_BUILD`, and a run without them fails with `SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING` in `error.code`.

For Cloudflare, install `@cloudflare/sandbox` 1.x instead and use the ViteHub Cloudflare host integration so it can emit the required Container, Durable Object binding, migration, and Worker exports. Both providers run remote, potentially billed infrastructure.

### Run with Docker in dev and on Node

`vite dev` runs each Sandbox Task in a new local Docker container, on every host, with no provider account. The Node host uses the same `container` driver in production. It needs no package other than `@vite-hub/sandbox`, only a `docker` CLI that reaches a Docker daemon:

```ts fragment
vitehub({ host: "node", sandbox: { tasks: true } })
// or, to set the driver explicitly:
vitehub({ sandbox: { tasks: { driver: "container" } } })
```

The container driver uses the [caged container runtime](#run-in-a-caged-container) with the `node:24-bookworm` image. Set `image` for another image with `sh` and `node`, `cpu` and `memory` (MiB) for the `docker run` limits, and `docker` for another Docker CLI. `networkPolicy` defaults to `"allow-all"` for a task, so a task can open any TCP or UDP connection, such as to a database. `"deny-all"` has no network exit, and `{ allow }` is the HTTP(S) allowlist through the broker. A policy other than `"allow-all"` needs rootful Docker Engine on native Linux. With `"allow-all"`, the driver also runs on Docker Desktop, OrbStack, WSL, and rootless Docker. On those daemons the container can reach more host routes, so the `executionAuthority` says `network: "unrestricted"`.

When the `docker` CLI is missing or cannot reach a daemon, the run fails with `SANDBOX_TASK_DOCKER_UNAVAILABLE`, and its `fix` names the next step. ViteHub never falls back to a process on the host. In `vite dev`, `remote: true` uses the host's Sandbox instead. `unsafeHostProcess: true` runs trusted tasks as local processes on the `trusted-host` runtime, with no isolation, on macOS, Linux, or WSL only. Nitro's `miniflare` runner cannot run local tasks; select `node-worker`.

In a Docker deploy, the app container needs a Docker daemon. The Dockerfile that `vitehub()` writes for the Node host copies the static `docker` CLI from `docker:29-cli` and shows the default run command, which mounts the host socket:

```sh
docker run --init -p 3000:3000 --env-file .env \
  -v /var/run/docker.sock:/var/run/docker.sock --group-add $(stat -c %g /var/run/docker.sock) my-app
```

With rootless Docker, mount `$XDG_RUNTIME_DIR/docker.sock` and use `--user root` in place of `--group-add`. The socket gives the app root access to the Docker host, so run only your own app this way. To keep the daemon off the app host, remove the mount and set `DOCKER_HOST` to a remote daemon, such as `tcp://sandbox-host:2376` with `DOCKER_TLS_VERIFY=1` and `DOCKER_CERT_PATH` set to a mounted folder with the client certificates. The generated image has no `ssh` client, so `ssh://` hosts do not work there. Or set `sandbox: { tasks: { driver: "vercel" } }` to use Vercel Sandbox with Vercel credentials.

### Run one Sandbox Task

Select the driver in `vitehub()`:

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ sandbox: { tasks: { driver: "vercel" } } })],
});
```

Create a package-backed Definition at `server/sandbox-tasks/release-notes/package.json`. The folder path supplies the name `release-notes`, and its manifest owns the timeout for each execution attempt:

```json
{
  "private": true,
  "type": "module",
  "vitehub": {
    "sandboxTask": {
      "timeout": "30s"
    }
  }
}
```

```ts
// server/sandbox-tasks/release-notes/index.ts
interface ReleaseNotesPayload {
  notes?: string;
}

export default async function releaseNotes(payload: ReleaseNotesPayload = {}) {
  return { summary: payload.notes?.split("\n")[0] ?? "" };
}
```

Invoke the discovered name from server code. `useSandboxTask(name).run()` returns `[error, data]` and infers its payload and decoded result from the Definition. For example, a `Date` result becomes an ISO string or `null`. A registered handler with a required payload requires that argument at invocation; optional and zero-argument handlers can be invoked without it. The handler's context defaults to `{}` when omitted:

```ts
// server/api/release-notes.get.ts
import { defineEventHandler } from "vite-hub/server";
import { useSandboxTask } from "vite-hub/sandbox/task";

export default defineEventHandler(async () => {
  const [error, notes] = await useSandboxTask("release-notes").run({
    notes: "ship it\nadd tests",
  });

  if (error) throw error;

  return notes;
});
```

Build through Vite so discovery and the runtime registry are generated, then start the server and request the route:

```sh
pnpm vite build
node .output/server/index.mjs &
curl http://localhost:3000/api/release-notes
```

The response is:

```json
{ "summary": "ship it" }
```

The Definition entrypoint does not import `@vite-hub/sandbox/task`. ViteHub calls its default function with `(payload, context)` and returns its awaited result.

`useSandboxTask(name).check()` checks provider prerequisites without opening a Sandbox or running the task. It returns `[error, undefined]` or `[undefined, { driver, capabilities, executionAuthority }]`. `capabilities` is the same object as `useSandbox().capabilities` for that driver. On Cloudflare it checks the binding and Container without starting it, and checks for a recent start failure only for a configured `sandboxId`. On Docker it checks the daemon version and any requirements for isolated egress. On Vercel it resolves credentials without verifying API access or prompting for login. A successful check does not guarantee a run will start. `useSandboxTask(name).capabilities` is a property that never throws. When the driver is unknown, every capability is false and `reasons` says why.

Pass `onOutput` to get each stdout and stderr line of the handler while it runs: `useSandboxTask("release-notes").run(payload, { onOutput: line => console.log(line.stream, line.text) })`. The result does not change. If the callback throws or rejects, the run fails with that error.

### Provider and lifecycle limits

- Set `cpu` (vCPUs) and `memory` (MiB) next to `driver`, such as `vitehub({ sandbox: { tasks: { driver: "cloudflare", cpu: 1, memory: 4096 } } })`. They are minimums, and ViteHub picks the smallest driver size that fits both. Vercel gets `resources.vcpus`: 1 or an even number up to 32, with 2048 MiB for each vCPU. Cloudflare gets the smallest instance type from `lite` to `standard-4`, and the default is `standard-1` (1/2 vCPU, 4096 MiB). On Cloudflare the size belongs to the Container class, so it applies to every task of the app. ViteHub keeps the `instance_type` of your own `containers` entry and fails the build when it is smaller than `cpu` or `memory`. `maxInstances` sets the Cloudflare Container limit (default 12).
- Driver selection belongs to application or host configuration, not to a Definition. `vitehub({ sandbox: { tasks: { driver: "vercel" } } })`, `"cloudflare"`, and `"container"` select a driver. The Node host infers `container`. `vitehub()` infers the driver from its Vercel, Cloudflare, and Node hosts.
- The container driver starts and removes one container for each run. It runs on the daemon of one host, so its concurrency is the capacity of that daemon.
- `vitehub.sandboxTask.timeout` is a Duration such as `"30s"`, longer than 0 and no longer than 2147483647 milliseconds. A bare number fails with `RUNTIME_DURATION_INVALID`. Without it, a run stops after 5 minutes on every driver. It bounds one execution attempt after driver startup, including staging and execution. The package install of a project task has its own 5 minute limit, outside the task timeout, and returns `SANDBOX_TASK_PREPARATION_TIMEOUT` with status 504 when it reaches it. Queueing, Sandbox startup, and retry delays can make the complete `run()` call take longer. An elapsed attempt timeout sends an internal abort signal to cancellable driver operations and returns `SANDBOX_TASK_TIMEOUT` in `error.code` with status 504. On Vercel, the Sandbox session gets the task timeout plus 30 seconds because its clock starts before Sandbox setup. ViteHub asks for 5 more minutes when the task installs packages. If the plan does not allow that extra time, ViteHub retries with less time for the install.
- `vitehub.sandboxTask.transfer` accepts the same transfer limits as `defineSandboxTask()`.
- Pass `signal` to `run()` when it belongs to a request or Agent Invocation. ViteHub forwards it to Sandbox startup and execution, cancels queued Cloudflare runs and retry backoff, and preserves the caller's abort reason. A Definition timeout remains the independent bound for each execution attempt.
- A failed run returns the code of the failure in `error.code`, such as `SANDBOX_TASK_HANDLER_ERROR`. `error.details` and `error.cause` keep every detail for server logs. `toResponse(error)` from `@vite-hub/runtime` sends only `code`, `why`, and `fix`, so no stack or process output reaches the client. `why` is the failure message, so a handler must not throw secrets.
- Vercel Sandbox sessions are closed in a `finally` block after success or failure. Cloudflare also creates and closes a unique Sandbox for each run unless you configure `sandboxId` or pass one to `run()`. Session cleanup failures return an error, even after a successful handler. So do Cloudflare invocation-file cleanup failures in a Sandbox that stays open after the run. A Sandbox that ViteHub closes after the run loses its files when it closes, so ViteHub does not delete them separately.
- Cloudflare can retry the whole Task before its first command starts. After that, only the transport retries an individual command when a cold start proves it did not run. Handler errors do not replay the Task.
- An explicit Cloudflare `sandboxId` opts into a shared Sandbox identity. ViteHub deletes invocation-local files after each attempt, caches prepared projects by digest inside that Sandbox, and serializes runs with the same ID within one runtime isolate. Separate Worker isolates can still enter the Sandbox concurrently, so use external coordination when deployment-wide serialization is required. ViteHub leaves an explicitly named Sandbox for idle shutdown after every run, also after a timeout or an abort. A timeout or an abort stops only that run's command, so runs from other isolates keep their Container. `sleepAfter` sets the idle time (default `"5m"`), and `keepAlive: true` raises it to the 6 hour Cloudflare maximum. A Sandbox without an ID still closes after each run, also with `keepAlive: true`.

The `cause` of a failed run keeps the original provider diagnostic. If execution and cleanup both fail, `error.cause` is an `AggregateError` with both failures. The primary error code and message stay unchanged. `toResponse(error)` omits causes.

### Security and isolation

A Sandbox Task Definition name and its typed arguments select work; they are not a permission boundary. Code inside the Sandbox can use whatever filesystem, environment, network, credentials, executables, and child-process authority the selected provider exposes.

Inspect that authority before execution when application policy depends on it:

```ts
import { useSandboxTask } from "@vite-hub/sandbox/task";

const [error, checked] = await useSandboxTask("release-notes").check();
console.log(error ?? checked.executionAuthority);
```

The descriptor reports the provider's complete `ExecutionAuthority`, including dimensions it cannot establish as `unknown`. Set `networkPolicy` in the `vercel`, `cloudflare`, or `container` provider options to limit outbound traffic, keep secrets in server environment or provider configuration, and do not treat container execution alone as authorization for untrusted code.

Payloads, context, and results must be JSON-serializable. Nested `Blob` and `Uint8Array` values cross the Sandbox boundary through invocation-local binary files, and Node.js `Buffer` values retain their type.

ViteHub limits what one run can send across the Sandbox boundary. The payload and context JSON can have at most 4 MiB of UTF-8 text, and so can the result JSON. Each direction can also have at most 64 binary files, 64 MiB of binary data, and 32 levels of nested arrays and objects. Set `transfer` on a Definition to change these limits:

```ts
import { defineSandboxTask } from "@vite-hub/sandbox/task";

export default defineSandboxTask({
  transfer: {
    maxInputBytes: 2_097_152,
    maxOutputBytes: 8_388_608,
    maxDepth: 24,
    maxSidecars: 16,
    maxSidecarBytes: 16_777_216,
  },
  run: async (payload: { image: Blob }) => payload,
});
```

Each limit is a whole number from 1 to 1073741824. A run that exceeds a limit fails with `SANDBOX_TASK_TRANSFER_LIMIT`. For input, the run fails before the handler starts and before ViteHub writes a binary file. For output, the run fails before ViteHub parses the result or reads a binary file. The byte limits count the UTF-8 JSON and the bytes of the binary values. The provider still sets its own execution and timeout limits.

### Package projects

ViteHub uses the package manifest's `packageManager`, then a lockfile at that package root, then npm. A matching `pnpm-workspace.yaml` moves preparation to the pnpm Workspace root and carries the transitive `workspace:*` dependency closure into the Sandbox while the entrypoint still runs from its package directory.

Package entrypoints are ESM projects. Keep `"type": "module"`, use explicit relative ESM imports for local `.ts` and `.mts` source, and depend on packages that expose runtime-ready JavaScript. ViteHub compiles reachable local TypeScript without bundling package dependencies or moving relative assets. It rejects CommonJS/CTS, local package aliases and self-references, imports that escape the selected package, and Workspace dependencies that expose TypeScript runtime entries.

Use `<path>.sandbox-task.ts` with `defineSandboxTask()` for a free-form Definition outside `server/sandbox-tasks`. Free-form Definitions use their nearest package project.

### Read more about Sandbox Tasks

- [Sandbox Task guide](https://vitehub.dev/docs/sandbox)
- [Sandbox execution and security model](https://vitehub.dev/docs/agents/sandboxes)
- [Runtime and host support](https://vitehub.dev/docs/frameworks-hosts/support-matrix)
- [ViteHub security policy](https://github.com/vite-hub/vitehub/blob/main/SECURITY.md)
