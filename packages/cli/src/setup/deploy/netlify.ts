import { resolveHostCredentials } from "@vite-hub/internal/host-credentials"
import { createNetlifyApiClient, isProvisionRequestError } from "@vite-hub/internal/provision"
import { join } from "pathe"

import { cliErrorDiagnostics } from "../../error-diagnostics.ts"
import { setupFailure, setupExitCodes } from "../envelope.ts"
import { commitMessage, hostCli, hostCliFailed, hostListFailed, isoTime, isRecord, lastJsonObject, optionalString, parseCommitMessage, runBoundedHostWork } from "./host.ts"

import type { DeployAdapter, DeployContext, HostDeployment, HostEnv, HostEnvContext, ListDeployments } from "./host.ts"

interface NetlifySite {
  id: string
  accountId?: string
}

const publishDir = "dist"
const functionsDir = ".netlify/v1/functions"

export function netlifyAdapter(context: DeployContext): DeployAdapter {
  const netlify = hostCli("netlify", "netlify-cli", context.root, context.env)
  const linked = context.link?.host === "netlify" && context.link.project.id ? context.link : undefined
  let site: NetlifySite | undefined = linked?.project.id ? { id: linked.project.id, ...(linked.account ? { accountId: linked.account.id } : {}) } : undefined

  return {
    async deploy() {
      const args = ["deploy", "--no-build", "--dir", join(context.root, publishDir), "--functions", join(context.root, functionsDir), "--json", ...(context.preview ? ["--context", "deploy-preview"] : ["--prod"])]
      args.push(...(site ? ["--site", site.id] : ["--site-name", context.projectName]))
      if (context.commit) args.push("--message", commitMessage(context.commit))
      const result = await context.run(netlify[0], [...netlify.slice(1), ...args], { cwd: context.root, env: context.env, show: true })
      if (result.exitCode !== 0) throw hostCliFailed("netlify deploy", result, context.secrets)
      const json = lastJsonObject(result.stdout)
      const url = optionalString(json?.url) ?? optionalString(json?.deploy_url)
      if (!url) throw hostCliFailed("netlify deploy printed no URL", result, context.secrets)
      const siteId = optionalString(json?.site_id)
      if (siteId && siteId !== site?.id) site = { id: siteId }
      const deploymentId = optionalString(json?.deploy_id)
      const name = optionalString(json?.site_name) ?? context.projectName
      return { url, ...(deploymentId ? { deploymentId } : {}), project: { ...(site ? { id: site.id } : {}), name, ...(site?.accountId ? { accountId: site.accountId } : {}) } }
    },
  }
}

const netlifyContexts = { preview: "deploy-preview", production: "production" } as const

const allContexts = ["production", "deploy-preview", "branch-deploy", "dev", "dev-server"] as const

interface NetlifyValue {
  context: string
  value: string
  context_parameter?: string
}

function netlifyValues(value: unknown): NetlifyValue[] | undefined {
  if (!Array.isArray(value)) return
  const values: NetlifyValue[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.context !== "string" || typeof item.value !== "string") return
    values.push({ context: item.context, value: item.value, ...(typeof item.context_parameter === "string" ? { context_parameter: item.context_parameter } : {}) })
  }
  return values
}

function netlifyUpdate(existing: unknown, name: string, context: string, value: string, secret: boolean) {
  const refuse = (reason: string) => setupFailure(cliErrorDiagnostics.SETUP_ENV_VALUE_UNSUPPORTED({ host: "netlify", name, reason }), setupExitCodes.conflict)
  if (!isRecord(existing) || !Array.isArray(existing.scopes)) throw refuse("The Netlify API returned the variable without its scopes.")
  const scopes = existing.scopes.filter(scope => typeof scope === "string")
  const wasSecret = existing.is_secret === true
  if (scopes.includes("functions") && (wasSecret || !secret)) return
  const values = netlifyValues(existing.values)
  if (!values) throw refuse("The Netlify API returned the variable without its values.")
  const others = values.flatMap(item => item.context === "all" ? allContexts.map(each => ({ ...item, context: each })) : [item]).filter(item => item.context !== context)
  if (wasSecret && others.some(item => item.context !== "dev")) {
    throw refuse(`It is a secret without Functions scope, and Netlify does not return the secret values of its other contexts, so ViteHub cannot keep them. Add Functions scope to ${name} in Netlify, then push again.`)
  }
  const isSecret = wasSecret || secret
  return {
    is_secret: isSecret,
    key: name,
    scopes: [...new Set([...scopes, "functions"])].filter(scope => !isSecret || !/^post[-_]processing$/u.test(scope)),
    values: [...others, { context, value }],
  }
}

/**
 * The environment variables of the linked site for one deploy context. Netlify CLI 27.11 (`netlify env:list --help`,
 * `netlify env:import --help`, in test/fixtures/host-cli-help/). `env:list --json` prints the names with values, so
 * its stdout never goes into an error. `env:set` takes the value as an argument, and `env:import` replaces a variable
 * in every context, so a value goes through the environment variables API with NETLIFY_AUTH_TOKEN instead:
 * https://open-api.netlify.com/#tag/environmentVariables
 */
export function netlifyEnv(context: HostEnvContext): HostEnv {
  const netlify = hostCli("netlify", "netlify-cli", context.root, context.env)
  const siteId = context.link.project.id ?? ""
  if (!siteId) throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOYMENTS_PROJECT_ID_REQUIRED({ host: "netlify" }), setupExitCodes.inputNeeded, { missing: [{ field: "project.id" }], rerun: "vitehub link --host netlify" })
  const deployContext = netlifyContexts[context.target]
  let accountId = context.link.account?.id
  let apiPromise: Promise<{ path: string, query: { site_id: string }, request: ReturnType<typeof createNetlifyApiClient> }> | undefined

  async function resolveApi() {
    const credentials = await resolveHostCredentials("netlify", { cwd: context.root, env: context.env })
    if (!credentials.ok) throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_CREDENTIALS_MISSING({ fix: credentials.fix, host: "netlify" }), setupExitCodes.inputNeeded, { missing: credentials.missing.map(field => ({ field })) })
    const request = createNetlifyApiClient(credentials.token, context.fetch)
    if (!accountId) {
      const site = await request(`/sites/${encodeURIComponent(siteId)}`)
      accountId = isRecord(site) ? optionalString(site.account_id) : undefined
      if (!accountId) throw cliErrorDiagnostics.CLI_R0001({ message: "[vitehub] The Netlify API returned a site without account_id." })
    }
    return { path: `/accounts/${encodeURIComponent(accountId)}/env`, query: { site_id: siteId }, request }
  }

  function api() {
    apiPromise ??= resolveApi().catch((error: unknown) => {
      apiPromise = undefined
      throw error
    })
    return apiPromise
  }

  async function setOne(name: string, value: string, { secret }: { secret: boolean }) {
    const { path, query, request } = await api()
    const existing = await request(`${path}/${encodeURIComponent(name)}`, { query }).catch((error: unknown) => {
      if (isProvisionRequestError(error) && error.status === 404) return undefined
      throw error
    })
    if (existing === undefined) {
      await request(path, { body: [{ is_secret: secret, key: name, scopes: ["functions"], values: [{ context: deployContext, value }] }], method: "POST", query })
      return
    }
    const update = netlifyUpdate(existing, name, deployContext, value, secret)
    if (update) await request(`${path}/${encodeURIComponent(name)}`, { body: update, method: "PUT", query })
    else await request(`${path}/${encodeURIComponent(name)}`, { body: { context: deployContext, value }, method: "PATCH", query })
  }

  return {
    async listSecretNames() {
      const result = await context.run(netlify[0], [...netlify.slice(1), "env:list", "--context", deployContext, "--scope", "functions", "--json", "--site", siteId], { cwd: context.root, env: context.env })
      if (result.exitCode !== 0) throw hostListFailed("netlify env:list", result, context.secrets)
      const value = lastJsonObject(result.stdout)
      if (!value) throw hostListFailed("netlify env:list printed no JSON", result, context.secrets)
      return Object.keys(value)
    },
    setSecret: setOne,
    async setSecrets(items) {
      if (!items.length) return
      if (items.length === 1) {
        const [item] = items
        await setOne(item!.name, item!.value, { secret: item!.secret })
        return
      }
      const { path, query, request } = await api()
      const listed = await request(path, { query })
      const existingByKey = new Map<string, unknown>()
      if (Array.isArray(listed)) {
        for (const entry of listed) {
          if (isRecord(entry) && typeof entry.key === "string") existingByKey.set(entry.key, entry)
        }
      }
      const toCreate: typeof items[number][] = []
      const plannedUpdates: { name: string, value: string, update: ReturnType<typeof netlifyUpdate> }[] = []
      for (const item of items) {
        const existing = existingByKey.get(item.name)
        if (existing === undefined) toCreate.push(item)
        else plannedUpdates.push({ name: item.name, update: netlifyUpdate(existing, item.name, deployContext, item.value, item.secret), value: item.value })
      }
      if (toCreate.length) {
        await request(path, {
          body: toCreate.map(item => ({ is_secret: item.secret, key: item.name, scopes: ["functions"], values: [{ context: deployContext, value: item.value }] })),
          method: "POST",
          query,
        })
      }
      await runBoundedHostWork(plannedUpdates, 5, async ({ name, update, value }) => {
        if (update) await request(`${path}/${encodeURIComponent(name)}`, { body: update, method: "PUT", query })
        else await request(`${path}/${encodeURIComponent(name)}`, { body: { context: deployContext, value }, method: "PATCH", query })
      })
    },
  }
}

const buildingStates = new Set(["new", "pending_review", "accepted", "enqueued", "building", "uploading", "uploaded", "preparing", "prepared", "processing", "processed", "retrying"])

function netlifyState(value: unknown): HostDeployment["state"] {
  if (value === "ready") return "ready"
  if (value === "error") return "error"
  if (value === "rejected") return "canceled"
  return typeof value === "string" && buildingStates.has(value) ? "building" : "unknown"
}

function parseNetlifyDeploys(value: unknown, published: string | undefined): HostDeployment[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item: unknown) => {
    const id = isRecord(item) ? optionalString(item.id) : undefined
    if (!id || !isRecord(item)) return []
    const marked = parseCommitMessage(item.title)
    const ref = optionalString(item.commit_ref)
    const commit: HostDeployment["commit"] = marked ? { ...marked, from: "vitehub" } : ref ? { dirty: false, from: "host", sha: ref } : undefined
    const url = optionalString(item.deploy_ssl_url) ?? optionalString(item.deploy_url)
    return [{
      createdAt: isoTime(item.created_at),
      id,
      live: id === published,
      source: marked ? "cli" : ref ? "git" : "unknown",
      state: netlifyState(item.state),
      target: item.context === "production" ? "production" : "preview",
      ...(url ? { url } : {}),
      ...(commit ? { commit } : {}),
    } satisfies HostDeployment]
  })
}

/**
 * Netlify API (https://open-api.netlify.com/), with the site id that `vitehub link` or the first `vitehub deploy` stored:
 * - `GET /api/v1/sites/{site_id}/deploys?per_page=`, newest first (`listSiteDeploys`).
 * - `GET /api/v1/sites/{site_id}`: `published_deploy.id` is the deploy that serves production (`getSite`).
 */
export const listNetlifyDeployments: ListDeployments = async (context, { limit, includeLive }) => {
  const siteId = context.link.project.id ?? ""
  if (!siteId) throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOYMENTS_PROJECT_ID_REQUIRED({ host: "netlify" }), setupExitCodes.inputNeeded, { missing: [{ field: "project.id" }], rerun: "vitehub link --host netlify" })
  const client = createNetlifyApiClient(context.credentials.token, context.fetch)
  const path = `/sites/${encodeURIComponent(siteId)}`
  const [site, deploys] = await Promise.all([client(path), client(`${path}/deploys`, { query: { page: "1", per_page: String(limit) } })])
  const published = isRecord(site) && isRecord(site.published_deploy) ? optionalString(site.published_deploy.id) : undefined
  const recent = parseNetlifyDeploys(deploys, published).slice(0, limit)
  if (includeLive && published && !recent.some(item => item.live)) {
    const live = await client(`/deploys/${encodeURIComponent(published)}`)
    recent.push(...parseNetlifyDeploys([live], published))
  }
  return recent
}
