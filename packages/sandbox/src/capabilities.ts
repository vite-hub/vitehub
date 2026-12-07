import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

/**
 * What one Sandbox driver can do. Read it from `useSandbox().capabilities` before you call an operation that a driver
 * can lack. A call to an operation whose flag is `false` returns `SANDBOX_OPERATION_UNSUPPORTED`.
 */
export type SandboxCapabilities = {
  /** `exec()` reads `stdin`. */
  readonly execStdin: boolean
  /** `spawn()` starts a long-running process. */
  readonly spawn: boolean
  /** `expose(port)` returns a URL that reaches a port of the Sandbox. */
  readonly ports: boolean
  /** `rename()` moves a path in one call. */
  readonly rename: boolean
  /** `cwd` can name a folder of the host machine. */
  readonly hostCwd: boolean
  /** `home.state` keeps Home folders between sessions. */
  readonly homeState: boolean
  /** `cpu` and `memory` set the size of the Sandbox. */
  readonly resources: boolean
  /** `networkPolicy` limits the network of the Sandbox. */
  readonly networkPolicy: boolean
  /** `credentials` adds secrets to outbound requests, so the Sandbox never holds the secret. */
  readonly credentials: boolean
  /** `fetch(port, request)` sends a request to a port of the Sandbox. */
  readonly fetch: boolean
  /** `status()` reports the state of the Sandbox. */
  readonly status: boolean
  /** `extend(duration)` adds time before the Sandbox stops. */
  readonly extend: boolean
  /** `setNetworkPolicy(policy)` changes the network of a running Sandbox. */
  readonly networkPolicyUpdate: boolean
  /** `spawn(command, args, { pty: true })` runs the process in a terminal. */
  readonly pty: boolean
  /** `useSandbox(id)` reaches the same Sandbox and its files after `close()`. `destroy()` deletes it. */
  readonly resume: boolean
  /** `snapshot()` saves the files of the Sandbox, and `useSandbox(id, { snapshot })` starts a new Sandbox from them. */
  readonly snapshot: boolean
}

const remoteHome = "The Sandbox runs on another machine and starts with no files of the host."

export const trustedHostCapabilities: SandboxCapabilities = defineDriverCapabilities("trusted-host", {
  execStdin: true,
  spawn: true,
  ports: true,
  rename: true,
  hostCwd: true,
  homeState: true,
  resources: false,
  networkPolicy: false,
  credentials: false,
  fetch: true,
  status: true,
  extend: false,
  networkPolicyUpdate: false,
  pty: false,
  resume: false,
  snapshot: false,
}, {
  resources: "Commands run as processes of the host and use all of its CPU and memory.",
  networkPolicy: "Commands run as processes of the host and share its network.",
  credentials: "Commands run as processes of the host, so there is no edge where a secret can be added.",
  extend: "A trusted-host session has no time limit, so there is nothing to extend.",
  networkPolicyUpdate: "Commands run as processes of the host and share its network, so there is no policy to change.",
  pty: "Node.js has no built-in pseudo terminal, and ViteHub adds no native module.",
  resume: "A trusted-host session runs in a temporary folder that is removed when it closes. Set `cwd` to a host folder to keep files.",
  snapshot: "A trusted-host session runs as processes of the host, and ViteHub has no copy of its files to save.",
})

export const containerCapabilities: SandboxCapabilities = defineDriverCapabilities("container", {
  execStdin: true,
  spawn: true,
  ports: false,
  rename: true,
  hostCwd: false,
  homeState: false,
  resources: true,
  networkPolicy: true,
  credentials: true,
  fetch: false,
  status: true,
  extend: false,
  networkPolicyUpdate: false,
  pty: false,
  resume: false,
  snapshot: false,
}, {
  ports: "The container driver publishes no port of the container.",
  hostCwd: "The container has its own file system. Import a Workspace into it.",
  homeState: "The container is removed when the session closes, and its Home folder goes with it.",
  fetch: "The container driver publishes no port of the container.",
  extend: "A container has no time limit. It runs until the session closes.",
  networkPolicyUpdate: "The broker container reads the policy when the Sandbox opens. Open a new Sandbox to change it.",
  pty: "ViteHub runs each command in the container without a terminal.",
  resume: "The container is removed when the session closes, and its files go with it.",
  snapshot: "The container driver does not save the container as an image.",
})

export const cloudflareCapabilities: SandboxCapabilities = defineDriverCapabilities("cloudflare", {
  execStdin: true,
  spawn: true,
  ports: false,
  rename: true,
  hostCwd: false,
  homeState: false,
  resources: false,
  networkPolicy: true,
  credentials: false,
  fetch: false,
  status: true,
  extend: false,
  networkPolicyUpdate: false,
  pty: false,
  resume: true,
  snapshot: false,
}, {
  resources: "The `instance_type` of the `containers` entry in the Wrangler config sets the size of a Cloudflare Container.",
  ports: "The Cloudflare Durable Object of ViteHub exposes no port of the Container.",
  hostCwd: remoteHome,
  homeState: "A new Cloudflare Container starts with no files, so Home folders are not kept.",
  credentials: "Cloudflare Sandbox has no hook that adds a header to outbound requests.",
  fetch: "The Cloudflare Durable Object of ViteHub exposes no port of the Container.",
  extend: "The Durable Object sets `sleepAfter` when it configures the Container, and has no call that changes it later.",
  networkPolicyUpdate: "A new networkPolicy destroys the Container and its files, so it cannot change on a running Sandbox.",
  pty: "The Durable Object of ViteHub runs each command without a terminal.",
  snapshot: "Cloudflare Sandbox 1.0 has no call that saves the files of a Container.",
})

export const vercelCapabilities: SandboxCapabilities = defineDriverCapabilities("vercel", {
  execStdin: true,
  spawn: true,
  ports: true,
  rename: true,
  hostCwd: false,
  homeState: false,
  resources: true,
  networkPolicy: true,
  credentials: true,
  fetch: true,
  status: true,
  extend: true,
  networkPolicyUpdate: true,
  pty: false,
  resume: true,
  snapshot: true,
}, {
  hostCwd: remoteHome,
  homeState: "A new Vercel Sandbox starts with no files, so Home folders are not kept.",
  pty: "Vercel opens a terminal through a WebSocket URL and a token. ViteHub has no bridge from it to a process yet.",
})

export const crabboxCapabilities: SandboxCapabilities = defineDriverCapabilities("crabbox", {
  execStdin: false,
  spawn: true,
  ports: true,
  rename: true,
  hostCwd: true,
  homeState: true,
  resources: false,
  networkPolicy: false,
  credentials: false,
  fetch: true,
  status: true,
  extend: false,
  networkPolicyUpdate: false,
  pty: false,
  resume: false,
  snapshot: false,
}, {
  resources: "Crabbox runs on a machine that you own, with the CPU and memory of that machine.",
  execStdin: "Crabbox runs each command over SSH with a closed input.",
  networkPolicy: "Crabbox runs on a machine that you own, with the network of that machine.",
  credentials: "Crabbox runs on a machine that you own, so there is no edge where a secret can be added.",
  extend: "ViteHub does not change the lease time of a Crabbox machine.",
  networkPolicyUpdate: "Crabbox runs on a machine that you own, with the network of that machine.",
  pty: "Crabbox runs each command over SSH without a terminal.",
  resume: "The Crabbox lease ends when the session closes.",
  snapshot: "Crabbox runs on a machine that you own, and ViteHub does not save its disk.",
})
