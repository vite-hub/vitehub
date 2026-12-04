import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { register } from "node:module"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { isMainThread, Worker } from "node:worker_threads"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"

const serverFile = new URL("../internal/test-server.js", import.meta.url)

function startWorker(root: string): Promise<{ server: string, worker: Worker }> {
  const worker = new Worker(serverFile, { execArgv: [], workerData: { root } })
  return new Promise((resolve, reject) => {
    worker.once("message", (server: string) => resolve({ server, worker }))
    worker.once("error", reject)
  })
}

async function sharedServer(root: string, runner: number): Promise<string> {
  const directory = join(root, ".vitehub", "test-server")
  mkdirSync(directory, { recursive: true })
  const addressFile = join(directory, `${runner}.url`)
  try {
    writeFileSync(`${addressFile}.lock`, "", { flag: "wx" })
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_OPTIONS" && name !== "NODE_TEST_CONTEXT"))
    spawn(process.execPath, [fileURLToPath(serverFile), root, addressFile, String(runner)], { detached: true, env, stdio: "ignore" }).unref()
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
  for (let attempt = 0; attempt < 1200; attempt++) {
    try {
      return readFileSync(addressFile, "utf8")
    }
    catch {
      await sleep(50)
    }
  }
  throw viteHubErrorDiagnostics.VITE_HUB_TEST_SERVER_TIMEOUT({ directory })
}

if (isMainThread) {
  process.env.NODE_ENV ??= "test"
  const root = process.cwd()
  const started = process.env.NODE_TEST_CONTEXT ? undefined : await startWorker(root)
  const server = started?.server ?? await sharedServer(root, process.ppid)
  register("../internal/test-loader.js", import.meta.url, { data: { server } })
  const setup = "vitehub-test:setup"
  await import(setup)
  started?.worker.unref()
}
