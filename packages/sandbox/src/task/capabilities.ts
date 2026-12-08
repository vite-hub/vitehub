import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { cloudflareFlags, cloudflareReasons, containerFlags, containerReasons, trustedHostFlags, trustedHostReasons, vercelFlags, vercelReasons } from "../internal/driver-capabilities.ts"

import type { SandboxCapabilities } from "../capabilities.ts"

/**
 * What one Sandbox Task driver can do: the flags of its Sandbox driver, and `reuse` and `warmStart`. Read it from
 * `useSandboxTask(name).check()`. A run option whose flag is `false` returns `SANDBOX_OPERATION_UNSUPPORTED`.
 */
export type SandboxTaskCapabilities = SandboxCapabilities & {
  /** `run(payload, { sandboxId })` reaches the same Sandbox, and the files of earlier runs, on each run with that id. */
  readonly reuse: boolean
  /** `snapshot()` saves a Sandbox with the installed packages of the Task, and `run(payload, { snapshot })` starts from it. */
  readonly warmStart: boolean
}

export const vercelTaskCapabilities: SandboxTaskCapabilities = defineDriverCapabilities("vercel", { ...vercelFlags, reuse: true, warmStart: true }, vercelReasons)

export const cloudflareTaskCapabilities: SandboxTaskCapabilities = defineDriverCapabilities("cloudflare", { ...cloudflareFlags, reuse: true, warmStart: false }, {
  ...cloudflareReasons,
  warmStart: "Cloudflare Sandbox 1.0 has no call that saves the files of a Container.",
})

export const containerTaskCapabilities: SandboxTaskCapabilities = defineDriverCapabilities("container", { ...containerFlags, reuse: false, warmStart: false }, {
  ...containerReasons,
  reuse: "Each run starts a new container and removes it when the run ends.",
  warmStart: "The container driver does not save the container as an image.",
})

export const localTaskCapabilities: SandboxTaskCapabilities = defineDriverCapabilities("local", { ...trustedHostFlags, reuse: false, warmStart: false }, {
  ...trustedHostReasons,
  reuse: "Each run of `unsafeHostProcess` uses a new temporary folder that is removed when the run ends.",
  warmStart: "A run of `unsafeHostProcess` is a process of the host, and ViteHub has no copy of its files to save.",
})
