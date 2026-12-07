---
title: AI sandbox providers compared
description: Compare Vercel Sandbox, Cloudflare Sandbox, and self-hosted runtimes as an AI agent sandbox. See isolation, limits, pricing, and the ViteHub setup for each.
seo.title: Vercel Sandbox vs Cloudflare Sandbox for AI agents
navigation.title: Sandbox providers
navigation.order: 22
icon: i-lucide-scale
navigation.group: Server work
---

An AI sandbox runs code that a model or a user wrote, away from your server and its secrets. ViteHub has five built-in Sandbox runtimes. Vercel Sandbox and Cloudflare Sandbox isolate the code in the cloud. The `container` runtime isolates it in a Docker container on a machine that you own. `trusted-host` and Crabbox run it on a machine that you own, without isolation.

Vendor facts below come from vendor docs on 2026-10-29. Limits and prices change, so check the linked pages before you decide.

::agent-only
Select the Sandbox runtime explicitly. Do not use `trusted-host` or Crabbox for untrusted code.

Before you rely on isolation, read `sandbox.plan.executionAuthority`, or `executionAuthority` from `resolveSandboxTaskRunner(name)`. Take vendor limits and prices from the linked vendor pages, not from this page.

Prove one successful run, one timeout, and cleanup on the selected runtime.
::

## What is an AI agent sandbox

An agent sandbox is where an agent's commands run: installs, tests, or generated code. It decides which files, network destinations, and credentials those commands can reach.

Approvals, tool policy, and Capabilities decide what the agent may do. The sandbox limits the damage when a command goes wrong.

## Compare sandbox providers

| | Vercel Sandbox | Cloudflare Sandbox | `container` | `trusted-host` | Crabbox |
| --- | --- | --- | --- | --- | --- |
| Isolation | A Firecracker microVM with its own filesystem and network. | A container, run as a microVM with its own kernel and network. | A Docker container. Agent Sandboxes have no outbound access by default and can use a broker; Sandbox Tasks have direct outbound access by default. | None. Only the Home and environment are private. | None on the target host. |
| ViteHub reports | `isolation: 'microvm'` | `isolation: 'container'` | `isolation: 'container'` | `isolation: 'none'` | `isolation: 'none'` |
| Where it runs | Vercel infrastructure. | Cloudflare Containers, behind a Durable Object of your Worker. | The Docker daemon of the ViteHub process. | The ViteHub process's machine. | Your Linux host, over SSH. |
| Startup | Vercel says milliseconds. | Cloudflare says cold starts are often 1 to 3 seconds. | About 1 to 3 seconds with a pulled image in our tests, plus the broker when it has an allowlist or credentials. | A local process. | Depends on your host. |
| Limits | Sessions up to 45 minutes on Hobby, 24 hours on Pro. Up to 8 vCPUs and 16 GB memory on Pro. | From 1/16 vCPU and 256 MiB to 4 vCPUs and 12 GiB. Stops after 10 idle minutes by default. | The limits of your Docker host. Optional `cpu`, `memory`, and `pidsLimit`. | Your machine's. An optional memory cap on Linux. | Your host's. |
| Pricing model | Usage based: active CPU, provisioned memory, creations, and data transfer. Hobby includes a monthly allowance. | Workers Paid plan. Billed per 10 ms of active vCPU, memory, and disk, plus Workers and Durable Objects usage. | The cost of your server. | Your server's cost. | Crabbox is free. You pay for the host. |
| Select it | `runtime: 'vercel'`, or the `vercel` host for Sandbox Tasks | `runtime: { kind: 'cloudflare', namespace }`, or the `cloudflare` host for Sandbox Tasks | `runtime: { kind: 'container', image }`, or the `node` host and `vite dev` for Sandbox Tasks | `runtime: 'trusted-host'` | `runtime: { kind: 'crabbox', profile }` |

Startup and limit values are vendor claims, not our measurements. Sources: [Vercel Sandbox](https://vercel.com/docs/sandbox), [Vercel Sandbox pricing and quotas](https://vercel.com/docs/sandbox/pricing), [Cloudflare Sandbox SDK](https://developers.cloudflare.com/sandbox/), [Cloudflare Containers limits](https://developers.cloudflare.com/containers/platform/limits/), [Cloudflare Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/), [Cloudflare container lifecycle](https://developers.cloudflare.com/containers/platform-details/architecture/), and [Crabbox](https://crabbox.sh/).

## Which ViteHub features use each sandbox

| Feature | Runtimes |
| --- | --- |
| [Sandbox Tasks](/docs/sandbox) with `runSandboxTask()` | Vercel Sandbox, Cloudflare Sandbox, and `container` on the `node` host and in `vite dev`. The container driver defaults to direct outbound access without a broker. See [Sandbox Task network policy](/docs/sandbox/hosts#network-policy). |
| [Agent Sandboxes](/docs/agents/sandboxes) for Codex and Claude Code | `container`, `trusted-host`, Crabbox, or a custom runtime that forwards process input. |
| `useSandbox()` from `vite-hub/sandbox` | All five, or a custom runtime. |

An Agent Sandbox starts the Codex or Claude Code process and sends it input while it runs. `container`, `trusted-host`, and Crabbox forward process input, so a provider Driver can use them through the Agent `sandbox` option. Vercel Sandbox and Cloudflare Sandbox do not forward process input.

## What useSandbox() can do on each runtime

`useSandbox().capabilities` tells what the driver can do. A call to an operation whose flag is `false` returns `SANDBOX_OPERATION_UNSUPPORTED`, and `error.data.reason` tells why. Each driver subpath, such as `@vite-hub/sandbox/drivers/vercel`, exports the same flags as `capabilities`. A test checks this table against them.

| Capability | Vercel Sandbox | Cloudflare Sandbox | `container` | `trusted-host` | Crabbox |
| --- | --- | --- | --- | --- | --- |
| `execStdin` | Yes | Yes | Yes | Yes | No. Each command runs over SSH with a closed input. |
| `spawn` | Yes | Yes | Yes | Yes | Yes |
| `ports` | Yes, with `ports` in the driver options. | No. The generated Durable Object exposes no port. | No. The container driver publishes no port. | Yes | Yes |
| `rename` | Yes | Yes | Yes | Yes | Yes |
| `hostCwd` | No. The Sandbox starts with no files of the host. | No. The Sandbox starts with no files of the host. | No. Import a Workspace into the container. | Yes | Yes |
| `homeState` | No. Each Sandbox starts with no files. | No. Each Container starts with no files. | No. The container is removed when the session closes. | Yes | Yes |
| `resources` | Yes. ViteHub picks the smallest vCPU count that gives `cpu` and `memory`. | No. The `instance_type` of the Wrangler `containers` entry sets the size. | Yes | No. Commands use all the CPU and memory of the host. | No. Crabbox uses the CPU and memory of your machine. |
| `networkPolicy` | Yes | Yes | Yes | No. Commands share the network of the host. | No. Commands use the network of your host. |
| `credentials` | Yes, through the Vercel network policy `transform`. | No. Cloudflare Sandbox cannot add a header to outbound requests. | Yes, through the broker. | No | No |
| `fetch` | Yes, with `ports` in the driver options. | No. The generated Durable Object exposes no port. | No. The container driver publishes no port. | Yes | Yes |
| `status` | Yes | Yes | Yes | Yes | Yes |
| `extend` | Yes, through `extendTimeout`. | No. `sleepAfter` is set when the Container starts. | No. A container runs until the session closes. | No. A session has no time limit. | No. ViteHub does not change the lease of a machine. |
| `networkPolicyUpdate` | Yes, through `updateNetworkPolicy`. Credentials apply only to hosts the new policy allows. | No. A new policy destroys the Container. | No. The broker reads the policy when it opens. | No. Commands share the network of the host. | No. Commands use the network of your host. |
| `pty` | No. ViteHub has no bridge to the Vercel terminal yet. | No. Commands run without a terminal. | No. Commands run without a terminal. | No. Node.js has no built-in pseudo terminal. | No. Commands run over SSH without a terminal. |
| `resume` | Yes. `useSandbox(id)` opens a persistent Vercel Sandbox with that name. | Yes, while the Container runs. It loses its files when it sleeps after `sleepAfter`. | No. The container is removed when the session closes. | No. The session folder is removed when it closes. | No. The lease ends when the session closes. |
| `snapshot` | Yes, through `snapshot()`. The Sandbox stops. | No. Cloudflare Sandbox 1.0 cannot save the files of a Container. | No. The container is not saved as an image. | No. There is no copy of the files to save. | No. ViteHub does not save the disk of your machine. |

## Vercel Sandbox for AI agents

[Vercel Sandbox](https://vercel.com/docs/sandbox) runs each sandbox in a Firecracker microVM, through the `@vercel/sandbox` SDK. On Vercel, it uses the project environment. Elsewhere, such as Netlify or the Vite dev server, set `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, and `VERCEL_PROJECT_ID`. A session ends after 5 minutes unless you set `timeout`; a Sandbox Task uses its Definition timeout.

Select it for Sandbox Tasks with the `vercel` host:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'vercel', sandboxTask: true },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({ host: 'vercel', sandboxTask: true }),
  ],
})
```
:::
::

When your server code owns the commands, install `@vercel/sandbox` and open a Sandbox directly. `networkPolicy: 'deny-all'` blocks network access:

```ts [server/utils/node-version.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function nodeVersion() {
  const sandbox = useSandbox('node-version', {
    driver: 'vercel',
    networkPolicy: 'deny-all',
  })
  try {
    const [error, result] = await sandbox.exec('node', ['-v'])
    if (error) throw error
    if (result.exitCode !== 0) throw new Error(result.stderr)
    return result.stdout
  }
  finally {
    await sandbox.close()
  }
}
```

Vercel offers persistent sandboxes, snapshots, custom images, and drives. ViteHub creates each Vercel Sandbox with `persistent: false` and has no options for these. It also starts with the `node24` runtime by default, while Vercel now recommends images over runtimes. For these features, use `@vercel/sandbox` directly.

## Cloudflare Sandbox for AI agents

[Cloudflare Sandbox](https://developers.cloudflare.com/sandbox/) runs a container on Cloudflare Containers, which your Worker reaches through a Durable Object. ViteHub generates that Durable Object. It starts the Container through the Workers Container API and uses the `Files` class of `@cloudflare/sandbox` 1.x for files. It needs Workers Paid.

Select it for Sandbox Tasks with the `cloudflare` host:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare', sandboxTask: true },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({ host: 'cloudflare', sandboxTask: true }),
  ],
})
```
:::
::

The host writes the Container, the Durable Object binding, the migration, and the Worker exports. If the container has no image, it generates a Dockerfile:

- It builds on `node:24-bookworm-slim` with git, curl, jq, and zip.
- It copies the `sandbox-shim` helper from the `docker.io/cloudflare/sandbox` image whose tag matches your `@cloudflare/sandbox` version.

A custom image must include bash and GNU coreutils (`timeout` on `PATH`), copy `/usr/local/bin/sandbox-shim` from that image, and keep running, such as with `CMD ["sleep", "infinity"]`. The generated container uses the `standard-1` instance type (1/2 vCPU, 4096 MiB) and allows 12 instances. Set `cpu`, `memory`, and `maxInstances` to change them, as [Size](/docs/sandbox/hosts#size) shows. Your own container entry with the same class name keeps its instance type.

Each Sandbox Task run gets a new Sandbox, closed at the end, unless you set `sandboxId` to share one. Cloudflare stops an idle container after 10 minutes by default, which stops billing. The next request gets a fresh container with no earlier state. Change this with `sleepAfter` or `keepAlive` in the [Cloudflare options](/docs/sandbox/hosts#cloudflare-options).

Limits:

- The Vite dev server cannot host the Container. With Nitro's `node-worker` dev runner, `vite dev` runs Sandbox Tasks in local Docker containers with the `container` runtime ([Development](/docs/sandbox/hosts#development)). To test the Cloudflare Container, build, then run `npx wrangler dev --config .output/server/wrangler.json`, which needs Docker.
- `networkPolicy` limits outbound traffic, as [Network policy](/docs/sandbox/hosts#network-policy) shows.
- The generated Durable Object has no preview URLs, so `session.ports` is unavailable. Spawned process output lives in the Durable Object's memory and ends with the Container.

## Caged containers with the container runtime

The `container` runtime runs each session in a new Docker container on the Docker daemon of the ViteHub process. The container is on an internal Docker network with no route out. By default, it has no network access at all.

When you set `networkPolicy` to a value other than `"deny-all"`, or set `credentials`, ViteHub also starts a broker container. With `"allow-all"` and no credentials, the container gets direct network access and no broker. It is a [mitmproxy](https://mitmproxy.org) process and the only network exit of the Sandbox. The broker allows only the hosts that you list. It also holds the real values of `credentials`. The Sandbox sees a random placeholder in each credential variable. The broker replaces the placeholder with the real value only in HTTPS request headers to the hosts of that credential. Any other use of a placeholder gets a `403`.

```ts [server/agents/review/agent.ts]
import { claudeCodeDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  sandbox: {
    runtime: {
      kind: 'container',
      image: 'ghcr.io/acme/agent-image:2026-11',
      networkPolicy: { allow: ['registry.npmjs.org', 'api.anthropic.com'] },
      credentials: {
        GH_TOKEN: {
          hosts: ['api.github.com', 'github.com', 'codeload.github.com'],
          value: () => process.env.GITHUB_BOT_TOKEN!,
        },
      },
    },
  },
  driver: claudeCodeDriver(),
})
```

The runtime reports `isolation: 'container'`. It reports `network: 'none'` without a network, `'restricted'` with an allowlist, and `'unrestricted'` for `'allow-all'` or an allowlist with `'*'`. It reports `credentials: 'provisioned'` when it brokers credentials. The Sandbox trusts the broker certificate through `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `GIT_SSL_CAINFO`, `CURL_CA_BUNDLE`, and `REQUESTS_CA_BUNDLE`, and finds the broker through `HTTPS_PROXY` and `NODE_USE_ENV_PROXY`. Nothing is installed into the image.

Plan for these limits:

- The ViteHub process needs the Docker CLI and Docker Engine 28 or newer. If the CLI or the daemon is missing, the run fails with `SANDBOX_DOCKER_UNAVAILABLE`. Unless the Sandbox has `"allow-all"` and no credentials, it needs rootful Docker Engine on native Linux: the isolated bridge has no host address, and the Sandbox cannot connect directly to host services. Docker Desktop, OrbStack, WSL, and rootless Docker have additional host routes outside this boundary, so these policies are rejected there before resources are created. Only `"allow-all"` without credentials works on those daemons: it skips the broker and permits direct access to host services. Serverless hosts cannot run the container runtime.
- Allowlist and credential host patterns without a port allow only port 443. Use `host:port` for another HTTP or HTTPS port.
- The image needs `sh`, coreutils, GNU `find`, and `git` for a `checkout`. Debian-based images such as `node:24-bookworm` work. BusyBox `find` does not.
- Git over SSH and other non-HTTP protocols cannot leave the Sandbox. Use HTTPS remotes.
- The runtime has no ports, no `cwd` mount, and no durable Home state. Use `checkout` and Workspace.
- The Sandbox cannot reach the ViteHub process, so an Agent in it cannot use Capability tools.
- Every process in the Sandbox can use a credential placeholder against its hosts. The broker keeps the value secret. It does not limit what a request does with it.

## Self-hosted sandboxes with trusted-host and Crabbox

`trusted-host` runs commands as the ViteHub process's user, on the same machine. Each session gets a private Home and only the declared environment variables. It does not isolate the filesystem, the network, processes, or installed programs.

[Crabbox](https://crabbox.sh/) is an MIT-licensed tool that runs commands on remote machines. ViteHub uses its Static SSH provider to run the same Sandbox declaration on a Linux host. Crabbox needs `cwd` or `checkout`, and keeps the private Home on the target host.

Use these two runtimes for Codex and Claude Code Agents that may control the host:

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  sandbox: {
    runtime: 'trusted-host',
    requires: ['git'],
    toolchain: 'project',
  },
  driver: codexDriver(),
})
```

::warning
Neither runtime protects the host from the Agent. Run the Agent only on a host that it may fully control.
::

[Sandboxes](/docs/agents/sandboxes) explains credentials, checkouts, and boot checks.

## Choose a sandbox for AI agents

- Untrusted code: Vercel Sandbox or Cloudflare Sandbox. Never `trusted-host`.
- An app on Cloudflare Workers: Cloudflare Sandbox. The host generates the bindings, and an idle container stops billing.
- Long jobs or more CPU: Vercel Sandbox. A Pro session runs up to 24 hours with up to 8 vCPUs. The largest Cloudflare instance has 4.
- Limited network access: Vercel Sandbox or the `container` runtime. ViteHub passes `networkPolicy` and reports the result.
- Codex or Claude Code with restricted credentials and network access on native Linux: the `container` runtime.
- Codex or Claude Code with the host user's full authority: `trusted-host` or Crabbox.

## Other AI sandbox platforms

ViteHub has no built-in runtime for E2B, Daytona, Modal, or other platforms. A custom runtime is an object with `name`, `prepare(input)`, and `open(input, options)`, so it can wrap another provider's SDK. See [Bring a custom runtime](https://github.com/vite-hub/vitehub/tree/main/packages/sandbox#bring-a-custom-runtime) in the package README.

## Inspect what a sandbox can reach

Each runtime declares what its commands can reach (`'unknown'` when it cannot prove it). Read it before a Sandbox Task runs:

```ts [server/sandbox-authority.ts]
import { resolveSandboxTaskRunner } from 'vite-hub/sandbox/task'

const runner = await resolveSandboxTaskRunner('release-notes')
console.log(runner.executionAuthority)
```

Read [Sandbox limits and errors](/docs/sandbox/limits-and-errors) before you accept untrusted input, and [Sandbox hosts](/docs/sandbox/hosts) for all provider options.
