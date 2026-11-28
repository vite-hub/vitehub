import { forgeGitCredentials, repoRef } from "vite-hub/forge"

import { configuredForge, isGitHubSource } from "../../utils/forge"
import { log, readRun, setStep } from "../../utils/runs"

// The first step gets the payload of startWorkflow(). Each next step gets the result of the step before it.
export default async function checkout(input: { runId: string }) {
  const run = await readRun(input.runId)
  await setStep(run, "checkout", { status: "running" })
  const forge = isGitHubSource(run.source) ? configuredForge() : undefined

  if (!forge) {
    const cloneUrl = isGitHubSource(run.source) ? `https://github.com/${run.source}.git` : run.source
    await log(run, "checkout", `Clone ${cloneUrl} without credentials.`)
    await setStep(run, "checkout", { status: "passed", detail: "No forge key: anonymous clone." })
    return { runId: run.id, cloneUrl, forge: false }
  }

  const [error, provider] = await forge.provider({ repository: run.source })
  if (error) {
    await setStep(run, "checkout", { status: "failed", detail: error.message })
    throw error
  }
  const repository = await provider.repos.get(repoRef(provider, run.source))
  const { url } = forgeGitCredentials({ forge: "github", baseUrl: forge.baseUrl, repository: run.source })
  await log(run, "checkout", `Clone ${url} at ${repository.defaultBranch ?? "the default branch"} with the forge token.`)
  await setStep(run, "checkout", { status: "passed", detail: `Default branch ${repository.defaultBranch ?? "unknown"}.` })
  // The token is not part of the result: the workflow provider stores step results.
  return { runId: run.id, cloneUrl: url, ref: repository.defaultBranch, forge: true }
}
