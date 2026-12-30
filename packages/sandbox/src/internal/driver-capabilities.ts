import { defineDriverCapabilities, unsupportedOperation } from "@vite-hub/runtime/capabilities"

import type { SandboxCapabilities } from "../capabilities.ts"

const remoteHome = "The Sandbox runs on another machine and starts with no files of the host."

export const hostProcessFlags = {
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
} satisfies Omit<SandboxCapabilities, "execStdin">

export const trustedHostFlags = { execStdin: true, ...hostProcessFlags } satisfies SandboxCapabilities

export const trustedHostReasons = {
  resources: "Commands run as processes of the host and use all of its CPU and memory.",
  networkPolicy: "Commands run as processes of the host and share its network.",
  credentials: "Commands run as processes of the host, so there is no edge where a secret can be added.",
  extend: "A trusted-host session has no time limit, so there is nothing to extend.",
  networkPolicyUpdate: "Commands run as processes of the host and share its network, so there is no policy to change.",
  pty: "Node.js has no built-in pseudo terminal, and ViteHub adds no native module.",
  resume: "A trusted-host session runs in a temporary folder that is removed when it closes. Set `cwd` to a host folder to keep files.",
  snapshot: "A trusted-host session runs as processes of the host, and ViteHub has no copy of its files to save.",
}

export const containerFlags = {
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
} satisfies SandboxCapabilities

export const containerReasons = {
  ports: "The container driver publishes no port of the container.",
  hostCwd: "The container has its own file system. Import a Workspace into it.",
  homeState: "The container is removed when the session closes, and its Home folder goes with it.",
  fetch: "The container driver publishes no port of the container.",
  extend: "A container has no time limit. It runs until the session closes.",
  networkPolicyUpdate: "The broker container reads the policy when the Sandbox opens. Open a new Sandbox to change it.",
  pty: "ViteHub runs each command in the container without a terminal.",
  resume: "The container is removed when the session closes, and its files go with it.",
  snapshot: "The container driver does not save the container as an image.",
}

export const cloudflareFlags = {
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
} satisfies SandboxCapabilities

export const cloudflareReasons = {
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
}

export const vercelFlags = {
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
} satisfies SandboxCapabilities

export const vercelReasons = {
  hostCwd: remoteHome,
  homeState: "A new Vercel Sandbox starts with no files, so Home folders are not kept.",
  pty: "Vercel opens a terminal through a WebSocket URL and a token. ViteHub has no bridge from it to a process yet.",
}

export function stdinUnsupported(driver: string, reason: string) {
  return unsupportedOperation("SANDBOX", defineDriverCapabilities(driver, { execStdin: false }, { execStdin: reason }), "execStdin")
}
