import { fork } from "node:child_process"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const supervisor = fileURLToPath(new URL("./nuxt-build-supervisor.mjs", import.meta.url))
const buildTimeoutMs = 840_000

export async function nuxtBuild(dir: string, preset: string, { command = join(dir, "node_modules/.bin/nuxt"), timeoutMs = buildTimeoutMs } = {}) {
  console.log(`[templates] nuxt build (${preset}) in ${dir}`)
  const child = fork(supervisor, [command, String(timeoutMs)], {
    cwd: dir,
    detached: true,
    env: { ...process.env, NITRO_PRESET: preset, NUXT_TELEMETRY_DISABLED: "1" },
    execArgv: [],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  })
  let logs = ""
  child.stdout?.setEncoding("utf8").on("data", chunk => { logs += chunk })
  child.stderr?.setEncoding("utf8").on("data", chunk => { logs += chunk })
  let timedOut = false
  child.on("message", message => { timedOut = message === "timeout" })
  const { code, signal } = await new Promise<{ code: number | null, signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject)
    child.once("close", (code, signal) => resolve({ code, signal }))
  })
  if (timedOut) throw new Error(`nuxt build in ${dir} did not finish in ${timeoutMs / 1000} s, so the harness stopped it.\n${logs}`)
  if (code !== 0) throw new Error(`nuxt build in ${dir} failed with ${signal ? `signal ${signal}` : `exit code ${code}`}.\n${logs}`)
}
