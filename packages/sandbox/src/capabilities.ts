import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { cloudflareFlags, cloudflareReasons, containerFlags, containerReasons, trustedHostFlags, trustedHostReasons, vercelFlags, vercelReasons } from "./internal/driver-capabilities.ts"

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


export const trustedHostCapabilities: SandboxCapabilities = defineDriverCapabilities("trusted-host", trustedHostFlags, trustedHostReasons)

export const containerCapabilities: SandboxCapabilities = defineDriverCapabilities("container", containerFlags, containerReasons)

export const cloudflareCapabilities: SandboxCapabilities = defineDriverCapabilities("cloudflare", cloudflareFlags, cloudflareReasons)

export const vercelCapabilities: SandboxCapabilities = defineDriverCapabilities("vercel", vercelFlags, vercelReasons)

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
