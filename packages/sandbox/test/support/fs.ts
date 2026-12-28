import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { onTestFinished } from "vitest"

const execFileAsync = promisify(execFile)

export type FileTreeValue = string | Uint8Array | Record<string, unknown>

export async function writeFiles(root: string, files: Readonly<Record<string, FileTreeValue>>) {
  for (const [relativePath, value] of Object.entries(files)) {
    const target = join(root, relativePath)
    await mkdir(dirname(target), { recursive: true })
    const content = typeof value === "string" || value instanceof Uint8Array
      ? value
      : JSON.stringify(value)
    await writeFile(target, content)
  }
}

export async function writeExecutable(dir: string, name: string, body: string) {
  const path = join(dir, name)
  await mkdir(dir, { recursive: true })
  await writeFile(path, body.startsWith("#!") ? body : `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return path
}

export async function withEnvironment<T>(
  environment: Record<string, string>,
  run: () => Promise<T>,
): Promise<T> {
  const original = Object.fromEntries(
    Object.keys(environment).map(name => [name, process.env[name]]),
  )
  Object.assign(process.env, environment)
  try {
    return await run()
  }
  finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, reject, resolve }
}

export async function writableTempRoot(prefix: string, parent = tmpdir()) {
  const dir = await mkdtemp(join(parent, prefix))
  onTestFinished(async () => {
    await execFileAsync("chmod", ["-R", "u+w", dir]).catch(() => undefined)
    await rm(dir, { force: true, recursive: true })
  })
  return dir
}
