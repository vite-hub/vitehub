---
title: Sandbox hosts
description: What Sandbox can do on Vercel, Cloudflare, a Docker container, trusted-host, and Crabbox, with the setup and limits of each driver.
navigation.title: Hosts
navigation.order: 9
icon: i-lucide-cloud-cog
---

The same `useSandbox()` calls run on every driver. The conformance suite runs one set of tests on each of the five drivers: commands, files, processes, ports, resume, and snapshots. This page lists what still differs.

## Capabilities

`useSandbox().capabilities` returns this table for the driver. A method with `false` returns `SANDBOX_OPERATION_UNSUPPORTED`. Its `error.data` has the `driver`, the `operation`, and the `reason` from the table. Each driver subpath, such as `@vite-hub/sandbox/drivers/vercel`, exports the same flags as `capabilities`. A test runs the table against the capabilities of each driver, so the two cannot differ.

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

`cpu` and `memory` need `resources`, `networkPolicy` needs `networkPolicy`, `credentials` needs `credentials`, and `useSandbox(id, { snapshot })` needs `snapshot`. A call with an option that the driver cannot honor returns the same error before it opens a Sandbox.

## Pick a driver

| Need | Driver |
| --- | --- |
| Untrusted code, with a microVM, resume, and snapshots | Vercel |
| An app on Cloudflare Workers | Cloudflare |
| Untrusted code on your own Linux machine, with a network policy and credentials | `container` |
| Commands with the full authority of the host user, in dev or CI | `trusted-host` |
| The same on a remote Linux machine that you own | Crabbox |

Set the driver for the app with `vitehub({ sandbox: { driver } })`, or for one call with `useSandbox(id, { driver })`. [Configure](/docs/sandbox/configure) shows both. Choosing a driver does not provision it. Vercel needs `@vercel/sandbox` and credentials. Cloudflare needs the `SANDBOX` binding, which the setup below generates. The [providers guide](/docs/guides/sandbox-providers) compares isolation, limits, and price.

## Drivers

Choose the provider in app or host config, not in the task.

| Driver | Configure with | Host support |
| --- | --- | --- |
| Vercel Sandbox | The `vercel` host, or `sandbox: { tasks: { driver: 'vercel' } }` | Vercel. Other hosts, such as Node and Netlify, with Vercel credentials set. |
| Cloudflare Sandbox | The `cloudflare` host | Cloudflare Workers with the generated Container and Durable Object binding. |
| Docker container | The `node` host, or `sandbox: { tasks: { driver: 'container' } }` | Node servers whose `docker` CLI reaches a Docker daemon. `vite dev` on every host. |

`sandbox: { tasks: true }` uses the Sandbox of the host. The `deno` and `netlify` hosts have no built-in Sandbox provider, so `sandbox: { tasks: true }` fails at config time there. Set `sandbox: { tasks: { driver: 'vercel' } }` to use Vercel Sandbox on the `node` or `netlify` host. `driver: 'cloudflare'` works only on the `cloudflare` host, and `driver: 'container'` only on the `node` host. The Vercel and Cloudflare providers run remote machines that may bill you. The container driver runs on your own Docker daemon.

To set provider options, give `sandbox.tasks` an object with the `driver` and the options from the tables below. The Nuxt module takes the same object in its `vitehub` options.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    sandbox: { tasks: { driver: 'cloudflare', keepAlive: true, sleepAfter: '30m' } },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    host: 'cloudflare',
    sandbox: { tasks: { driver: 'cloudflare', keepAlive: true, sleepAfter: '30m' } },
  })],
})
```
:::
::

### Development

The Vite or Nuxt dev server runs each Sandbox Task in a new Docker container on your computer, on every host, and removes the container after the run. You need Docker and no provider account. `executionAuthority` reports `isolation: 'container'`. The container uses the `node:24-bookworm` image and the [container options](#container-options). The first run pulls the image.

If the `docker` CLI is missing or Docker is not running, the run fails with `SANDBOX_TASK_DOCKER_UNAVAILABLE`. Start Docker and check that `docker version` works. ViteHub does not fall back to a process on your computer.

For Cloudflare apps, use Nitro's `node-worker` dev runner (`nitro.devServer.runner: 'node-worker'`). The `miniflare` dev runner cannot start the container.

To run the tasks in the host's Sandbox during development, set `remote: true`:

```ts fragment
sandbox: { tasks: { driver: 'vercel', remote: true } }
```

With `remote: true`, the Vercel provider needs Vercel credentials. The Cloudflare provider still cannot run in the dev server, because the dev server cannot host a Container. The `cloudflare` host writes the Durable Object and Container only to `.output/server/wrangler.json`. Build, then run `npx wrangler dev --config .output/server/wrangler.json`. Wrangler needs Docker.

When the Cloudflare Sandbox cannot run a Container, the run fails fast with its own code, so check `error.code` and do not match the message:

| Code | Cause |
| --- | --- |
| `SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING` | The Durable Object has no Container, such as with `wrangler dev --enable-containers=false` or a Worker deployed without the `containers` entry. |
| `SANDBOX_TASK_CLOUDFLARE_CONTAINER_START_FAILED` | The Container stopped before it ran a command. The message ends with the host message. `wrangler dev` on rootless Docker fails this way after about 20 seconds: use rootful Docker. Calls to the same Sandbox then fail at once for 30 seconds. |

A Container that is still provisioning or waiting for capacity can retry without the 30-second wait.

When you cannot run Docker and you trust every task, `unsafeHostProcess: true` runs each task as a Node process on your computer, in a temporary folder that the run removes. The process is not isolated: it can read your files and use your network, and `executionAuthority` reports `isolation: 'none'`. It works on macOS, Linux, and WSL, and it rejects every `networkPolicy` other than `'allow-all'`. Builds ignore it.

```ts fragment
sandbox: { tasks: { unsafeHostProcess: true } }
```

### Node and Docker deploys

On the `node` host, `sandbox: { tasks: true }` uses the container driver. The server runs the `docker` CLI, which uses the local daemon socket or `DOCKER_HOST`. Each run starts one container and removes it, so the capacity of that daemon limits how many tasks run at once.

In a Docker deploy, the app container needs a Docker daemon too. The `.output/Dockerfile` that ViteHub writes copies the static `docker` CLI from `docker:29-cli`, and its usage comment mounts the host socket. This is the default:

```sh
docker build -t my-app .output
docker run --init -p 3000:3000 --env-file .env -v my-app-data:/app/.vitehub \
  -v /var/run/docker.sock:/var/run/docker.sock --group-add $(stat -c %g /var/run/docker.sock) my-app
```

`--group-add` lets the `node` user of the image use the socket. With rootless Docker, mount `$XDG_RUNTIME_DIR/docker.sock` and add `--user root`. Root in a rootless container is your own host user, and the host group of the socket does not exist in the container. The socket gives the app root access to the Docker host, so use it only for your own app. To keep the daemon off the app host, do not mount the socket and set `DOCKER_HOST` to a remote daemon, such as `tcp://sandbox-host:2376` with `DOCKER_TLS_VERIFY=1` and `DOCKER_CERT_PATH` set to a mounted folder with the client certificates. The generated image has no `ssh` client, so `ssh://` hosts do not work there. To use no daemon, set `sandbox: { tasks: { driver: 'vercel' } }` with Vercel credentials.

### Size

Set the size of the machine that runs every Sandbox Task with `cpu` and `memory` in `sandbox.tasks`. The two options work the same on every driver.

```ts fragment
sandbox: { tasks: { driver: 'cloudflare', cpu: 1, memory: 4096 } }
```

| Option | Type | Description |
| --- | --- | --- |
| `cpu` | `number` | Minimum vCPUs, such as `2` or `0.5`. |
| `memory` | `number` | Minimum memory in MiB, such as `4096`. |

Both values are minimums. ViteHub picks the smallest provider size that gives at least `cpu` and at least `memory`:

| Provider | Size that ViteHub picks | Default | Largest |
| --- | --- | --- | --- |
| Vercel | `resources.vcpus`. Vercel gives 2048 MiB for each vCPU, so ViteHub uses the larger of `cpu` and `memory / 2048`, rounded up to 1 or the next even number. | Vercel default: 2 vCPU, 4096 MiB | 32 vCPU. Your Vercel plan can allow fewer. |
| Docker container | `docker run --cpus` gets `cpu`, and `--memory` gets `memory`. | No limit | The limits of the Docker host. |
| Cloudflare | The smallest instance type from `lite`, `basic`, `standard-1`, `standard-2`, `standard-3`, and `standard-4` that fits both values. | `standard-1`: 1/2 vCPU, 4096 MiB | `standard-4`: 4 vCPU, 12288 MiB |

A size above the largest fails the build with `SANDBOX_TASK_SIZE_TOO_LARGE`.

On Cloudflare, the size belongs to the Container class in `wrangler.json`, so it applies to every Sandbox Task of the app. It is not a per-run value. When your own `containers` entry sets `instance_type`, ViteHub keeps it. If that instance type is smaller than `cpu` or `memory`, the build fails with `SANDBOX_TASK_CLOUDFLARE_INSTANCE_TYPE_TOO_SMALL`. ViteHub does not change your entry, and it does not let a task run with less memory than you asked for.

On Cloudflare, `vitehub inspect resources` shows the instance type and the instance limit of the Container.

### Vercel options

| Option | Default | Description |
| --- | --- | --- |
| `runtime` | `'node24'` | Runtime image. With a `snapshot` source, the snapshot sets the runtime, so ViteHub sends none unless you set one. |
| `ports` | - | Ports to expose. |
| `source` | - | Source to load. |
| `networkPolicy` | `'allow-all'` | Outbound traffic. See [Network policy](#network-policy). Vercel also takes `subnets`. |
| `token`, `teamId`, `projectId` | - | Credentials. Or set `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, and `VERCEL_PROJECT_ID`, or use the project environment. |

On Vercel, the Sandbox signs in with the OIDC token of the deployment. Anywhere else, such as `vite preview` or a Node server, a Sandbox Task needs `token`, `teamId`, and `projectId`, their env variables, or an OIDC token. Run `npx vercel link` and `npx vercel env pull` and load `.env.local` into the server env to set `VERCEL_OIDC_TOKEN`. With `@vercel/sandbox` 4, you can also point `VERCEL_OIDC_TOKEN_FILE` to a readable token file. A build that finds no credentials prints `SANDBOX_TASK_VERCEL_CREDENTIALS_NOT_AT_BUILD`. A run without credentials fails with `SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING` in `error.code`.

The low-level `vercel` runtime of `@vite-hub/sandbox` throws `SANDBOX_VERCEL_CREDENTIALS_MISSING` when it cannot sign in. Use OIDC or pass `token`, `teamId`, and `projectId` in `runtime: { kind: "vercel", token, teamId, projectId }`. Unlike Sandbox Tasks, the low-level runtime does not read `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, or `VERCEL_PROJECT_ID`.

### Container options

| Option | Default | Description |
| --- | --- | --- |
| `image` | `'node:24-bookworm'` | Image of the Sandbox container. It must have `sh` and `node`. When it has Corepack, `pnpm` and `yarn` work. |
| `docker` | `'docker'` | Docker CLI command. Set `DOCKER_HOST` in the server env to use a remote daemon. |
| `networkPolicy` | `'allow-all'` | Outbound traffic. See [Network policy](#network-policy). |

`cpu` and `memory` set `docker run --cpus` and `--memory`. The container runs on the [caged container runtime](https://github.com/vite-hub/vitehub/tree/main/packages/sandbox#run-in-a-caged-container): no `NET_RAW` and a process limit. With `'allow-all'`, the container is on its own bridge network with direct internet access. With `'deny-all'` or `{ allow }`, it is on an internal network, and a broker container is the only network exit.

### Cloudflare options

| Option | Default | Description |
| --- | --- | --- |
| `binding` | `'SANDBOX'` | Durable Object binding name. |
| `className` | `'Sandbox'` | Exported Durable Object class name. |
| `migrationTag` | `'v1'` | Wrangler migration tag that creates the Durable Object class. Set it when you deploy onto an existing Worker whose last migration tag is not `v1`, else the deploy fails with Cloudflare error 10074. |
| `name` | - | Container name. The `cloudflare` host builds it from the app name. |
| `maxInstances` | `12` | Maximum number of Containers that run at the same time. Your own `containers` entry can set `max_instances` instead. If both are set and differ, the build fails with `SANDBOX_TASK_CLOUDFLARE_MAX_INSTANCES_CONFLICT`. |
| `sandboxId` | - | One Sandbox ID for every run. The Sandbox stays after each run until it is idle for `sleepAfter`. |
| `sleepAfter` | `'5m'` | Idle time before Cloudflare stops the Container. Use a Duration such as `'30s'`, `'5m'`, or `'1h'`. Replace a legacy number of seconds such as `30` with `'30s'`. |
| `keepAlive` | `false` | Set the idle time to 6 hours, the Cloudflare maximum. Use it with `sandboxId` to keep a warm Sandbox between runs. A Sandbox without `sandboxId` still stops after each run. |
| `normalizeId` | `false` | Lowercase the Sandbox ID before it names the Durable Object. |
| `networkPolicy` | `'allow-all'` | Outbound traffic. See [Network policy](#network-policy). |

On Cloudflare, ViteHub writes the Container, Durable Object binding, migration, and Worker exports to Provider Output (the generated host files). It writes `.vitehub/sandbox-task/Dockerfile` when the container has no image.

The generated image runs `tini` as its first process, so it collects the processes that commands leave behind. ViteHub starts each spawned command in its own process group with bash job control, so a kill or a timeout also stops its child processes.

The generated image is `node:24-bookworm-slim` with only the tools that ViteHub uses: `bash`, `git`, `ps` (procps), `tini`, and the CA certificates. It has no `curl`, `jq`, `unzip`, `wget`, `zip`, or `file`. When a Sandbox Task needs another tool, write your own Dockerfile from the generated one, add an `apt-get install` line for the tool, and set it as the container `image`.

For a custom image, give your container a complete Dockerfile that copies `/usr/local/bin/sandbox-shim` from `docker.io/cloudflare/sandbox:<installed @cloudflare/sandbox version>`. Keep `bash` in the image. It is the only tool that process groups need. Use an init process such as `tini` as the entrypoint. Without an init, processes that commands leave behind stay as zombies. On Vercel, set `runtime` or `source`. There is no helper for partial Dockerfiles, because image syntax differs between providers.

## Network policy

Every driver takes the same `networkPolicy`. The container driver, also in `vite dev`, turns it into the container network: `'allow-all'` has no limit for any protocol or port, `'deny-all'` has no network exit, and `{ allow }` lets the broker reach only those hosts. `'deny-all'` and `{ allow }` need rootful Docker Engine on native Linux. Docker Desktop, OrbStack, WSL, and rootless Docker have host routes outside the container network, so the driver rejects these policies there before it starts a container. The container driver rejects Vercel `subnets`. To develop with a restrictive policy on another Docker, use `remote: true` on Vercel or the Wrangler setup above on Cloudflare.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    sandbox: {
      tasks: {
        driver: 'cloudflare',
        networkPolicy: { allow: ['registry.npmjs.org', '*.github.com'] },
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'cloudflare',
      sandbox: {
        tasks: {
          driver: 'cloudflare',
          networkPolicy: { allow: ['registry.npmjs.org', '*.github.com'] },
        },
      },
    }),
  ],
})
```
:::
::

| Value | Outbound traffic | `executionAuthority.network` |
| --- | --- | --- |
| `'allow-all'` (default) | All traffic. | `'unrestricted'` |
| `'deny-all'` | No traffic. Package installs fail too. | `'none'` |
| `{ allow: [...] }` | HTTP and HTTPS to the listed hostnames only. Other hosts and protocols fail. | `'restricted'` |

`'*.example.com'` matches subdomains only, not `example.com`. Add `registry.npmjs.org` when a task installs packages.

On Vercel, the Sandbox matches HTTPS hosts by TLS SNI and does not decrypt the traffic.

On Cloudflare, the generated Worker exports a `SandboxOutbound` entrypoint. Cloudflare sends HTTP on port 80 and HTTPS on port 443 to an allowed host through it, and decrypts that HTTPS traffic with its own CA. The entrypoint checks the request host against the list again and answers 403 for other hosts, so a `Host` header that differs from the TLS server name cannot reach them. ViteHub sets `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`, and `GIT_SSL_CAINFO` on every command, so Node.js, curl, Python, and Git trust that CA. Other tools must use one of these variables. Names of other hosts do not resolve. The list takes at most 64 hostnames and no IP addresses. The Worker needs a `compatibility_date` of `2025-11-17` or later.

Cloudflare applies the policy when the Container starts, so the policy belongs to the Sandbox, not to the container class. When a shared `sandboxId` opens with another policy, ViteHub stops its Container and starts a new one. Files and processes in the old Container are lost.

## Related guides

Read [Choose Cloudflare Sandbox or Vercel Sandbox](/docs/guides/sandbox-providers) to compare setup, boundaries, and checks.
