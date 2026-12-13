import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { cp, rename, rm } from "node:fs/promises"
import { basename, relative } from "node:path"

const keptFailedProviderOutputArtifactDirs = new Set<string>()

function failureText(failure: unknown): string {
  return failure instanceof Error ? `${failure.message}\n${failure.stack ?? ""}` : String(failure)
}

/**
 * Removes retained provider output after readers release it, tolerating transient filesystem contention. Pass the
 * build failure when a failed build discards its generation: with `VITEHUB_KEEP_FAILED_BUILD=1` the folder stays
 * for inspection.
 */
export async function removeProviderOutputArtifactDir(path: string, failure?: unknown): Promise<void> {
  if (failure !== undefined) {
    const shown = relative(process.cwd(), path) || path
    if (/^(?:1|true)$/i.test(process.env.VITEHUB_KEEP_FAILED_BUILD ?? "")) {
      if (!existsSync(path)) return
      if (!keptFailedProviderOutputArtifactDirs.has(path)) console.warn(`[vitehub] The build failed. ViteHub kept its provider sources in ${shown} so you can inspect them. Remove the folder when you are done.`)
      keptFailedProviderOutputArtifactDirs.add(path)
      return
    }
    if (failureText(failure).includes(basename(path))) console.warn(`[vitehub] The build error names files in ${shown}, which ViteHub removes after a failed build. Set VITEHUB_KEEP_FAILED_BUILD=1 to keep them.`)
  }
  await rm(path, {
    force: true,
    maxRetries: 5,
    recursive: true,
    retryDelay: 50,
  })
}

export async function replaceProviderOutputDir(
  generatedDir: string,
  fromDir: string,
  stage: (nextDir: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<{ commit: () => Promise<void>, rollback: () => Promise<void> }> {
  const nextDir = `${generatedDir}.${randomUUID()}.next`
  const previousDir = `${generatedDir}.${randomUUID()}.previous`
  let swapped = false
  let movedPrevious = false
  const rollback = async () => {
    if (swapped) await rm(generatedDir, { force: true, recursive: true })
    if (movedPrevious) await rename(previousDir, generatedDir)
    swapped = false
    movedPrevious = false
  }
  try {
    await cp(fromDir, nextDir, { recursive: true })
    await stage(nextDir)
    signal?.throwIfAborted()
    if (existsSync(generatedDir)) {
      await rename(generatedDir, previousDir)
      movedPrevious = true
    }
    await rename(nextDir, generatedDir)
    swapped = true
    signal?.throwIfAborted()
  }
  catch (error) {
    try {
      await rollback()
      await rm(nextDir, { force: true, recursive: true })
    }
    catch (restoreError) {
      throw new AggregateError([error, restoreError], "Generated provider artifact rollback failed")
    }
    throw error
  }
  return {
    commit: async () => {
      swapped = false
      if (!movedPrevious) return
      movedPrevious = false
      await removeProviderOutputArtifactDir(previousDir).catch(() => undefined)
    },
    rollback,
  }
}
