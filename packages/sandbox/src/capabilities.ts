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
  /** The driver limits the network of the Sandbox. */
  readonly networkPolicy: boolean
  /** The driver adds credentials to outbound requests, so the Sandbox never holds the secret. */
  readonly credentials: boolean
}

const remoteHome = "The Sandbox runs on another machine and starts with no files of the host."

export const trustedHostCapabilities: SandboxCapabilities = defineDriverCapabilities("trusted-host", {
  execStdin: true,
  spawn: true,
  ports: true,
  rename: true,
  hostCwd: true,
  homeState: true,
  networkPolicy: false,
  credentials: false,
}, {
  networkPolicy: "Commands run as processes of the host and share its network.",
  credentials: "Commands run as processes of the host, so there is no edge where a secret can be added.",
})

export const containerCapabilities: SandboxCapabilities = defineDriverCapabilities("container", {
  execStdin: true,
  spawn: true,
  ports: false,
  rename: true,
  hostCwd: false,
  homeState: false,
  networkPolicy: true,
  credentials: true,
}, {
  ports: "The container driver publishes no port of the container.",
  hostCwd: "The container has its own file system. Import a Workspace into it.",
  homeState: "The container is removed when the session closes, and its Home folder goes with it.",
})

export const cloudflareCapabilities: SandboxCapabilities = defineDriverCapabilities("cloudflare", {
  execStdin: true,
  spawn: true,
  ports: false,
  rename: true,
  hostCwd: false,
  homeState: false,
  networkPolicy: true,
  credentials: false,
}, {
  ports: "The Cloudflare Durable Object of ViteHub exposes no port of the Container.",
  hostCwd: remoteHome,
  homeState: "A new Cloudflare Container starts with no files, so Home folders are not kept.",
  credentials: "Cloudflare Sandbox has no hook that adds a header to outbound requests.",
})

export const vercelCapabilities: SandboxCapabilities = defineDriverCapabilities("vercel", {
  execStdin: true,
  spawn: true,
  ports: true,
  rename: true,
  hostCwd: false,
  homeState: false,
  networkPolicy: true,
  credentials: false,
}, {
  hostCwd: remoteHome,
  homeState: "A new Vercel Sandbox starts with no files, so Home folders are not kept.",
  credentials: "ViteHub does not use the Vercel network policy transform yet.",
})

export const crabboxCapabilities: SandboxCapabilities = defineDriverCapabilities("crabbox", {
  execStdin: false,
  spawn: true,
  ports: true,
  rename: true,
  hostCwd: true,
  homeState: true,
  networkPolicy: false,
  credentials: false,
}, {
  execStdin: "Crabbox runs each command over SSH with a closed input.",
  networkPolicy: "Crabbox runs on a machine that you own, with the network of that machine.",
  credentials: "Crabbox runs on a machine that you own, so there is no edge where a secret can be added.",
})
