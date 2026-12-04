import { checkForge, forgeGitCredentials, repoRef, useForge } from "vite-hub/forge"

import { log, readRun, setStep } from "../../utils/runs"

export default async function checkout(input: { runId: string }) {
  const run = await readRun(input.runId)
  await setStep(run, "checkout", { status: "running" })
  const [unconfigured] = await checkForge()
  if (unconfigured && unconfigured.code !== "FORGE_MISSING_ENV") {
    await setStep(run, "checkout", { status: "failed", detail: unconfigured.message })
    throw unconfigured
  }

  if (unconfigured) {
    const cloneUrl = `https://github.com/${run.source}.git`
    await log(run, "checkout", `Clone ${cloneUrl} without credentials.`)
    await setStep(run, "checkout", { status: "passed", detail: "Anonymous clone." })
    return { runId: run.id, cloneUrl, ref: run.branch || undefined, archive: false }
  }

  const forge = useForge()
  const [error, provider] = await forge.provider({ repository: run.source })
  if (error) {
    await setStep(run, "checkout", { status: "failed", detail: error.message })
    throw error
  }
  const repository = await provider.repos.get(repoRef(provider, run.source))
  const ref = run.branch || repository.defaultBranch
  const archive = repository.visibility !== "public"
  const { url } = forgeGitCredentials({ forge: "github", baseUrl: forge.baseUrl, repository: run.source })
  await log(run, "checkout", archive ? `Fetch a source archive for ${run.source}.` : `Clone ${url} without credentials.`)
  await setStep(run, "checkout", { status: "passed", detail: ref ? `Branch ${ref}.` : "Default branch." })
  return { runId: run.id, cloneUrl: url, ref, archive }
}
