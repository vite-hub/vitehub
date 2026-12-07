import { defineDriverCapabilities, inspectCapabilities } from "@vite-hub/runtime/capabilities"

import { cloudflareCapabilities, containerCapabilities, trustedHostCapabilities, vercelCapabilities } from "../capabilities.ts"

import type { CapabilityReasons } from "@vite-hub/runtime/capabilities"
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

type TaskFlags = { reuse: true } | { reuse: false, reuseReason: string }
type WarmFlags = { warmStart: true } | { warmStart: false, warmStartReason: string }

function defineTaskCapabilities(driver: string, session: SandboxCapabilities, reuse: TaskFlags, warm: WarmFlags): SandboxTaskCapabilities {
  // SAFETY: Each session comes from defineDriverCapabilities with reasons for its false flags, and the task flag unions require a reason whenever either new flag is false.
  const reasons = {
    ...inspectCapabilities(session)?.reasons,
    ...(reuse.reuse ? {} : { reuse: reuse.reuseReason }),
    ...(warm.warmStart ? {} : { warmStart: warm.warmStartReason }),
  } as CapabilityReasons<SandboxTaskCapabilities>
  return defineDriverCapabilities<SandboxTaskCapabilities>(driver, { ...session, reuse: reuse.reuse, warmStart: warm.warmStart }, reasons)
}

export const vercelTaskCapabilities: SandboxTaskCapabilities = defineTaskCapabilities("vercel", vercelCapabilities, { reuse: true }, { warmStart: true })

export const cloudflareTaskCapabilities: SandboxTaskCapabilities = defineTaskCapabilities("cloudflare", cloudflareCapabilities, { reuse: true }, {
  warmStart: false,
  warmStartReason: "Cloudflare Sandbox 1.0 has no call that saves the files of a Container.",
})

export const containerTaskCapabilities: SandboxTaskCapabilities = defineTaskCapabilities("container", containerCapabilities, {
  reuse: false,
  reuseReason: "Each run starts a new container and removes it when the run ends.",
}, {
  warmStart: false,
  warmStartReason: "The container driver does not save the container as an image.",
})

export const localTaskCapabilities: SandboxTaskCapabilities = defineTaskCapabilities("local", trustedHostCapabilities, {
  reuse: false,
  reuseReason: "Each run of `unsafeHostProcess` uses a new temporary folder that is removed when the run ends.",
}, {
  warmStart: false,
  warmStartReason: "A run of `unsafeHostProcess` is a process of the host, and ViteHub has no copy of its files to save.",
})
