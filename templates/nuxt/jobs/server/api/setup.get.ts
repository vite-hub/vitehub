import { defineEventHandler } from "vite-hub/server"
import { email } from "vite-hub/email"
import { inspectServerEnv, useServerEnv } from "vite-hub/env"
import { checkForge } from "vite-hub/forge"
import { resolvePublicUrl } from "vite-hub/runtime"
import { useSandboxTask } from "vite-hub/sandbox/task"

export default defineEventHandler(async (event) => {
  const [{ entries }, [forgeError, forge], [sandboxError, sandbox]] = await Promise.all([inspectServerEnv(event), checkForge(), useSandboxTask("review").check()])
  return {
    dev: import.meta.dev,
    keys: entries.flatMap(entry => entry.description && entry.names?.length
      ? [{ name: entry.names.at(-1)!, unlocks: entry.description, status: entry.status }]
      : []),
    sandbox: sandboxError ? { ready: false as const, message: sandboxError.message } : { ready: true as const, provider: sandbox.provider },
    forge: forgeError ? { ready: false as const, missing: forgeError.code === "FORGE_MISSING_ENV", message: forgeError.message } : { ready: true as const, auth: forge.auth },
    email: { canSend: email.canSend, to: Boolean(useServerEnv().digest.to) },
    schedule: { cronSecretMissing: Boolean(process.env.VERCEL) && !useServerEnv().schedule.cronSecret },
    publicUrl: resolvePublicUrl() ?? null,
  }
})
