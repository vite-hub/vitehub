import { execFile } from "node:child_process"
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { afterAll, beforeAll, it } from "vitest"

const execFileAsync = promisify(execFile)
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const fixtureRoot = join(packageRoot, "fixtures", "published-types")
const tsc = resolve(packageRoot, "../../node_modules/typescript/bin/tsc")
const phaseTimeout = 15_000
const phaseEnvelopeTimeout = 20_000
const setupEnvelopeTimeout = 45_000
let consumerRoot: string | undefined

async function runProcess(command: string, args: string[], cwd: string): Promise<void> {
  try {
    await execFileAsync(command, args, {
      cwd,
      killSignal: "SIGKILL",
      timeout: phaseTimeout,
    })
  }
  catch (error) {
    const output = error as Error & { stderr?: string, stdout?: string }
    throw new Error([output.message, output.stdout, output.stderr].filter(Boolean).join("\n"), { cause: error })
  }
}

beforeAll(async () => {
  consumerRoot = await mkdtemp(join(tmpdir(), "vitehub-runtime-types-"))
  await cp(fixtureRoot, consumerRoot, { recursive: true })
  await runProcess("pnpm", [
    "pack",
    "--pack-destination",
    consumerRoot,
  ], packageRoot)
  const archive = (await readdir(consumerRoot)).find(name => name.endsWith(".tgz"))
  if (!archive) throw new Error("Runtime pack did not produce a tarball")
  const modules = join(consumerRoot, "node_modules")
  const packedRoot = join(modules, "@vite-hub", "runtime")
  await mkdir(packedRoot, { recursive: true })
  await runProcess("tar", ["-xzf", join(consumerRoot, archive), "--strip-components=1"], packedRoot)

  const manifest: { dependencies?: Record<string, string> } = JSON.parse(await readFile(join(packedRoot, "package.json"), "utf8"))
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    const link = join(modules, name)
    await mkdir(dirname(link), { recursive: true })
    await symlink(join(packageRoot, "node_modules", name), link, "junction")
  }
}, setupEnvelopeTimeout)

afterAll(async () => {
  if (consumerRoot) await rm(consumerRoot, { force: true, recursive: true })
})

it("publishes the ViteHub error contract", { timeout: phaseEnvelopeTimeout }, async () => {
  await runProcess(process.execPath, [tsc, "--noEmit", "-p", consumerRoot!], packageRoot)
})
