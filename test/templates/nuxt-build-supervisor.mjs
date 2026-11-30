import { spawn } from "node:child_process"
import { once } from "node:events"

import { stopChild } from "../local/process.mjs"

const [command, timeoutMs] = process.argv.slice(2)
const workerDisconnected = process.connected ? once(process, "disconnect") : Promise.resolve()
const build = spawn(command, ["build"], {
  detached: true,
  stdio: ["ignore", "inherit", "inherit"],
})
let timer
try {
  const result = await Promise.race([
    once(build, "exit").then(([code, signal]) => ({ code, signal })),
    workerDisconnected.then(() => ({ disconnected: true })),
    new Promise(resolve => { timer = setTimeout(() => resolve({ timedOut: true }), Number(timeoutMs)) }),
  ]).finally(async () => {
    clearTimeout(timer)
    if (build.pid) await stopChild(build)
  })
  if (result.timedOut && process.connected) process.send("timeout", () => {})
  if (result.signal) console.error(`Nuxt exited on ${result.signal}.`)
  process.exitCode = result.code ?? 1
}
finally {
  if (process.connected) process.disconnect()
}
