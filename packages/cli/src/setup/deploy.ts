import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import process from "node:process"
import { createInterface } from "node:readline/promises"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

import { withStdoutOnStderr } from "@vite-hub/internal/cli"
import { locateViteHubConfig } from "@vite-hub/internal/config-edit"
import { hostFromNitroPreset } from "@vite-hub/internal/deployment"
import { resolveHostCredentials } from "@vite-hub/internal/host-credentials"
import { isRecord } from "@vite-hub/internal/object"
import { basename, join } from "pathe"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { interactiveTerminal } from "../interactive.ts"
import { build, readBuildOutput } from "./build-output.ts"
import { formatFailedChecks, rollbackFor, runDeployChecks, submitIndexNow } from "./deploy/after.ts"
import { formatDeployConsole, linkDeployedApp, openDeployConsole, readsConsoleKey } from "./deploy/console.ts"
import { checkoutPushError, formatDeployCheckouts, prepareDeployCheckouts, pushDeployCheckouts } from "./deploy/checkouts.ts"
import { cloudflareAdapter } from "./deploy/cloudflare.ts"
import { denoAdapter, denoOrganization } from "./deploy/deno.ts"
import { createDeployRun, readDeployCommit } from "./deploy/host.ts"
import { readLiveDeployment } from "./deployments.ts"
import { netlifyAdapter } from "./deploy/netlify.ts"
import { checkPreviewResources, consumePreview, type PreviewResource } from "./deploy/preview.ts"
import { provisionForDeploy } from "./deploy/provision.ts"
import { hasVercelLogin, resolveVercelTarget, vercelAdapter, vercelDeployLink } from "./deploy/vercel.ts"
import { setupExitCodes, type SetupFailure, setupFailure, writeSetupError, writeSetupJson } from "./envelope.ts"
import { checkDeployEnv, hostEnvs } from "./env.ts"
import { addSetupLink, ensureViteHubGitignore, hostRequired, readSetupLinks, selectSetupLink, writeSeparateResourcesNote } from "./link.ts"
import { readSetupProject } from "./project.ts"
import { readSetupHost, shellQuote } from "./status.ts"

import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { HostCredentials } from "@vite-hub/internal/host-credentials"
import type { DeployCheckResult, DeployIndexNowOutput, DeployRollback } from "./deploy/after.ts"
import type { DeployCheckouts, DeployCheckoutsOutput } from "./deploy/checkouts.ts"
import type { DeployConsole, DeployConsoleOutput } from "./deploy/console.ts"
import type { DeployAdapter, DeployCommit, DeployContext, DeployHost, DeployResult, DeployRun, HostDeployment } from "./deploy/host.ts"
import type { DeployEnvOutput } from "./env.ts"
import type { DeployProvisionOutput } from "./deploy/provision.ts"
import type { SetupLink, SetupLinks } from "./link.ts"
import type { SetupProject } from "./project.ts"

const deployHosts: readonly DeployHost[] = ["cloudflare", "vercel", "netlify", "deno"]
const temporaryHosts: readonly DeployHost[] = ["cloudflare", "vercel"]

const usage = "vitehub deploy [--host <host>] [--preview [--allow-shared <resource>]] [--push-env] [--no-build] [--no-provision] [--no-push] [--no-check] [--no-index-now] [--no-console] [--temporary] [--yes] [--json]"

const help = `--host picks a host target of .vitehub/link.json. Without it, deploy uses the default target. The build runs
with VITEHUB_HOST set to that host, which wins over \`host\` in vitehub(). Each host has its own resources, such as D1,
KV, R2, and libSQL.

--preview skips provisioning. It lists write targets and stops for shared or unverified resources.
Repeat --allow-shared <resource> for each one you accept, for example --allow-shared d1:DB.
--yes and --no-provision do not skip this check.

On Cloudflare and Vercel, a production deploy first creates the missing resources of the app, such as D1, KV, R2, Queues, and Vercel
Blob, with the same login, and records their ids in .vitehub/provision.json. The build binds those ids, and a second
deploy creates nothing. It lists what it creates and asks first, unless you pass --yes. --no-provision skips it.

With checkout folders in vitehub.lock, a production deploy pulls them and checks for conflicts before the build, and
pushes them after the deploy, as \`vitehub push\` does. A --preview deploy does not push, so a preview never writes
the shared Workspace ref. --no-push skips the pull, the check and the push.

After the build, deploy checks the env names that the build lists. A production deploy reads stage production, a
--preview deploy stage preview: the shell, then .env.<stage> files. Each required name must be on the host or have a
local value, or nothing is deployed. Deploy sets the names that the host lacks from their local values; --push-env
also replaces the names that the host has. Cloudflare gets the values with the new version through --secrets-file.
Cloudflare always re-supplies local stage values and needs a local value for every existing Worker secret, so an
omitted secret cannot inherit from another stage. With --yes, a missing VITEHUB_SECRET is generated and set.

After the upload, deploy requests the paths of \`deploy.check\` in vitehub(), and the health route with \`health\`, on
the deployed URL. When one does not answer with a 2xx status, deploy exits with 1 and prints the command that rolls
production back to the deployment it replaced. --no-check skips the checks. When the host reports no URL, such as a
Worker whose routes have a wildcard host or a narrower path, deploy skips the checks and IndexNow with a warning. With \`deploy.indexNow\`, a production
deploy that passed its checks then sends the URLs of /sitemap.xml to IndexNow. --no-index-now skips it.

With \`console: true\` in vitehub() and a \`vitehub login\`, a production deploy links the app in that Console. It
links the deployed URL, sets the \`VITEHUB_CONSOLE_KEY_<NAME>\` key of the link on the host when the host lacks it,
checks that the app answers a signed request of the Console, and prints the Console page of the app. A second deploy
keeps the same link. On Cloudflare, it also re-supplies the key of the Console with each version. Other hosts read a
new variable on the next deploy, so the first deploy there deploys a second time. Without a login, deploy needs the
key on the host or in a local value, as for any other env name. --no-console skips the Console.
`

export interface SetupDeployArgs {
  /** The host of --host, as the user wrote it. */
  host?: string
  preview: boolean
  allowShared: string[]
  /** `--push-env`: set every local value on the host, also the names that the host has. */
  pushEnv: boolean
  build: boolean
  /** False with --no-provision. */
  provision: boolean
  /** False with --no-push. A preview deploy never pushes. */
  push: boolean
  /** False with --no-check: do not request the `deploy.check` paths after the upload. */
  check: boolean
  /** False with --no-index-now: do not send the sitemap URLs to IndexNow. */
  indexNow: boolean
  /** False with --no-console: do not link the app in the Console of the saved login. */
  console: boolean
  temporary: boolean
  yes: boolean
  json: boolean
  help: boolean
}

/** What `vitehub deploy --json` prints, after `schemaVersion: 1`. */
export interface SetupDeployOutput {
  previewResources?: PreviewResource[]
  host: DeployHost
  /** The URL that serves the new version. Missing when the host reports none, such as a Worker with only `*.example.com/*` routes. */
  url?: string
  deploymentId?: string
  version?: string
  temporary?: { claimUrl: string, expiresAt?: string }
  commit?: DeployCommit
  /** The host resources that the deploy provisioned. Missing when the host has none, or with --no-provision. */
  provision?: DeployProvisionOutput
  /** The Workspace push of the checkout folders of `vitehub.lock`. Missing when the deploy did not push. */
  checkouts?: DeployCheckoutsOutput
  /** The env names that the deploy checked and set. Never a value. */
  env: DeployEnvOutput
  /** The `deploy.check` paths and how the deployed app answered. Missing when the build has none, with --no-check, or without `url`. */
  checks?: DeployCheckResult[]
  /** How to roll production back. Only when a check failed. */
  rollback?: DeployRollback
  /** The IndexNow submission. Missing when the build has no `deploy.indexNow`, for a preview, and with --no-index-now. */
  indexNow?: DeployIndexNowOutput
  /** The Console link. Missing without `console: true`, without a `vitehub login`, for a preview, and with --no-console. */
  console?: DeployConsoleOutput
}

export function readDeployArgs(args: readonly string[]): SetupDeployArgs {
  const parsed = readDeployOptions(args)
  if (parsed.allowShared.length && !parsed.preview) {
    throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] --allow-shared requires --preview. Usage: ${usage}` })
  }
  return parsed
}

function readDeployOptions(args: readonly string[]): SetupDeployArgs {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: {
        "allow-shared": { type: "string", multiple: true, default: [] },
        "help": { short: "h", type: "boolean", default: false },
        "host": { type: "string" },
        "json": { type: "boolean", default: false },
        "no-build": { type: "boolean", default: false },
        "no-check": { type: "boolean", default: false },
        "no-console": { type: "boolean", default: false },
        "no-index-now": { type: "boolean", default: false },
        "no-provision": { type: "boolean", default: false },
        "no-push": { type: "boolean", default: false },
        "preview": { type: "boolean", default: false },
        "push-env": { type: "boolean", default: false },
        "temporary": { type: "boolean", default: false },
        "yes": { short: "y", type: "boolean", default: false },
      },
      strict: true,
    })
    return { allowShared: values["allow-shared"], build: !values["no-build"], check: !values["no-check"], console: !values["no-console"], help: values.help, indexNow: !values["no-index-now"], ...(values.host === undefined ? {} : { host: values.host }), json: values.json, preview: values.preview, pushEnv: values["push-env"], provision: !values["no-provision"], push: !values["no-push"], temporary: values.temporary, yes: values.yes }
  }
  catch (error: unknown) {
    throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${error instanceof Error ? error.message : String(error)} Usage: ${usage}` })
  }
}

function rerunCommand(args: SetupDeployArgs, extra: { provision?: boolean, temporary?: boolean } = {}): string {
  return ["vitehub deploy", ...(args.host ? [`--host ${args.host}`] : []), ...(args.preview ? ["--preview", ...args.allowShared.map(resource => `--allow-shared ${shellQuote(resource)}`)] : []), ...(args.pushEnv ? ["--push-env"] : []), ...(args.build ? [] : ["--no-build"]), ...(args.provision && extra.provision !== false ? [] : ["--no-provision"]), ...(args.push ? [] : ["--no-push"]), ...(args.check ? [] : ["--no-check"]), ...(args.indexNow ? [] : ["--no-index-now"]), ...(args.console ? [] : ["--no-console"]), ...(args.temporary || extra.temporary ? ["--temporary"] : []), "--yes", ...(args.json ? ["--json"] : [])].join(" ")
}

function supportedHost(host: string): DeployHost {
  const found = deployHosts.find(item => item === host)
  if (!found) throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_HOST_UNSUPPORTED({ host }), setupExitCodes.conflict)
  return found
}

async function configuredDeployHost(project: SetupProject, env: NodeJS.ProcessEnv): Promise<string> {
  const status = readSetupHost(project, env)
  if (status.name !== "unknown" || !project.viteHubConfigRoot) return status.name
  const aboveFile = project.configFile && project.configSource !== undefined ? locateViteHubConfig(project.configFile, project.configSource) : project.config
  if (aboveFile && (!aboveFile.ok || aboveFile.site.layers.some(layer => layer.keys.host || (layer.spread && !layer.passthrough?.has("host"))))) return status.name
  const config = project.vitehubConfig?.config
  if (config?.ok && config.site.layers.some(layer => layer.keys.host?.kind === "literal")) return status.name
  const root = project.viteHubConfigRoot
  return withStdoutOnStderr(async () => {
    const require = createRequire(join(project.root, "package.json"))
    const framework: unknown = await import(pathToFileURL(require.resolve("vite-hub")).href)
    if (!isRecord(framework) || typeof framework.loadVitehubConfig !== "function") return status.name
    const loaded: unknown = await framework.loadVitehubConfig(root)
    if (!isRecord(loaded) || !isRecord(loaded.options)) return status.name
    return readSetupHost({ ...project, config: undefined }, env, loaded.options).name
  })
}

/** Picks the default target, else the only target, else the configured host, for deploy and provision. */
export async function resolveDefaultDeployTarget(root: string, env: NodeJS.ProcessEnv, command: string): Promise<{ host: string, link: SetupLink | undefined }> {
  const project = await readSetupProject(root, env)
  const selected = selectSetupLink(await readSetupLinks(project.root))
  if ("ambiguous" in selected) throw hostRequired(selected.ambiguous, command)
  return { host: selected.link?.host ?? await configuredDeployHost(project, env), link: selected.link }
}

async function deployTarget(project: SetupProject, links: SetupLinks, option: string | undefined, env: NodeJS.ProcessEnv): Promise<{ host: DeployHost, link: SetupLink | undefined }> {
  if (option !== undefined) {
    const named = hostFromNitroPreset(option)
    if (!named) throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] Unknown host ${JSON.stringify(option)}. Use cloudflare, vercel, netlify, or deno. Usage: ${usage}` })
    const host = supportedHost(named)
    return { host, link: links.targets.find(target => target.host === host) }
  }
  const selected = selectSetupLink(links)
  if ("ambiguous" in selected) throw hostRequired(selected.ambiguous, "vitehub deploy")
  if (selected.link) return { host: selected.link.host, link: selected.link }
  return { host: supportedHost(await configuredDeployHost(project, env)), link: undefined }
}

function temporaryUnsupported(reason: string): SetupFailure {
  return setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_TEMPORARY_UNSUPPORTED({ reason }), setupExitCodes.conflict)
}

function assertTemporary(host: DeployHost, args: SetupDeployArgs, credentials: HostCredentials, project: SetupProject, env: NodeJS.ProcessEnv): void {
  if (!temporaryHosts.includes(host)) throw temporaryUnsupported(`${host} has no temporary deploy. Only cloudflare and vercel have one.`)
  if (args.preview) throw temporaryUnsupported("A temporary deploy always goes to production, so --preview does not apply.")
  if (credentials.ok) throw temporaryUnsupported(`It is for a machine without a ${host} login, and credentials were found (${credentials.source}).`)
  if (host === "vercel") {
    if (env.CI && env.CI !== "0" && env.CI !== "false") throw temporaryUnsupported("The Vercel CLI refuses temporary deploys in CI.")
    if (existsSync(join(project.root, ".vercel", "project.json"))) throw temporaryUnsupported("The folder is linked to a Vercel project in .vercel/project.json.")
  }
}

function credentialsMissing(host: DeployHost, credentials: Extract<HostCredentials, { ok: false }>, args: SetupDeployArgs): SetupFailure {
  const temporary = temporaryHosts.includes(host)
  const offer = temporary
    ? ` Or deploy without an account: run \`${rerunCommand(args, { temporary: true })}\`${host === "cloudflare" ? " and claim the Worker within 60 minutes" : " and claim the deployment with the link that it prints"}.`
    : ""
  return setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_CREDENTIALS_MISSING({ fix: `${credentials.fix}${offer}`, host }), setupExitCodes.inputNeeded, {
    missing: credentials.missing.map(field => ({ field })),
    ...(temporary ? { rerun: rerunCommand(args, { temporary: true }) } : {}),
  })
}

async function confirmDeploy(name: string, host: DeployHost, preview: boolean): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return /^y(?:es)?$/iu.test((await terminal.question(`Deploy ${name} to ${host}${preview ? " as a preview" : " production"}? [y/N] `)).trim())
  }
  finally {
    terminal.close()
  }
}

async function hostAdapter(host: DeployHost, context: DeployContext): Promise<DeployAdapter> {
  switch (host) {
    case "cloudflare": return await cloudflareAdapter(context)
    case "vercel": return vercelAdapter(context)
    case "netlify": return netlifyAdapter(context)
    case "deno": return await denoAdapter(context, denoOrganization(context.link, context.env))
  }
}

async function recordLink(root: string, host: DeployHost, result: DeployResult, fallbackName: string): Promise<void> {
  const project = result.project ?? { name: fallbackName }
  await addSetupLink(root, {
    host,
    ...(project.accountId ? { account: { id: project.accountId } } : {}),
    project: { ...(project.id ? { id: project.id } : {}), name: project.name },
    ...(host === "cloudflare" ? { resourceScope: fallbackName } : {}),
    verified: false,
    linkedAt: new Date().toISOString(),
  })
}

function writeDeployed(output: SetupDeployOutput, name: string, context: ViteHubCliContext): void {
  context.stdout.write(`Deployed ${name} to ${output.host}${output.url ? `: ${output.url}` : "."}\n`)
  if (output.deploymentId) context.stdout.write(`Deployment: ${output.deploymentId}\n`)
  if (output.version) context.stdout.write(`Version: ${output.version}\n`)
  if (output.commit) context.stdout.write(`Commit: ${output.commit.sha}${output.commit.dirty ? " (with uncommitted changes)" : ""}\n`)
  for (const check of output.checks ?? []) context.stdout.write(`Checked ${check.path}: ${check.status ?? check.error}\n`)
  if (output.console) context.stdout.write(formatDeployConsole(output.console))
  if (output.temporary) {
    const window = output.host === "cloudflare" ? "within 60 minutes" : output.temporary.expiresAt ? `before ${output.temporary.expiresAt}` : "soon"
    context.stdout.write(`This is a temporary deploy. Claim it ${window}, or the host deletes it. Do not share the claim link:\n${output.temporary.claimUrl}\n`)
  }
}

async function pushCheckouts(checkouts: DeployCheckouts, deployed: SetupDeployOutput, args: SetupDeployArgs, context: ViteHubCliContext): Promise<SetupDeployOutput> {
  try {
    const pushed = await pushDeployCheckouts(checkouts, context)
    if (!args.json) context.stdout.write(formatDeployCheckouts(pushed))
    return { ...deployed, checkouts: pushed }
  }
  catch (error: unknown) {
    const failure = checkoutPushError(error)
    throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_PUSH_FAILED({ fix: failure.fix, message: `${failure.code}: ${failure.message}`, url: deployed.url }), setupExitCodes.error, {
      data: { ...deployed, checkouts: { error: failure } },
      rerun: "vitehub push",
    })
  }
}

async function runDeploy(args: SetupDeployArgs, context: ViteHubCliContext): Promise<number> {
  const project = await readSetupProject(context.rootDir, context.env)
  const links = await readSetupLinks(project.root)
  const { host, link: savedLink } = await deployTarget(project, links, args.host, context.env)
  if (args.preview && host === "deno") throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_PREVIEW_UNSUPPORTED({ host }), setupExitCodes.conflict)
  const credentials = await resolveHostCredentials(host, { cwd: project.root, env: context.env, ...(context.runHostCli ? { run: context.runHostCli } : {}) })
  const vercelLogin = host === "vercel" && !credentials.ok && await hasVercelLogin(project.root, context)
  if (args.temporary && vercelLogin) throw temporaryUnsupported("It is for a machine without a vercel login, and a saved CLI login was found.")
  if (args.temporary) assertTemporary(host, args, credentials, project, context.env)
  else if (!credentials.ok && !vercelLogin) throw credentialsMissing(host, credentials, args)
  const link = host === "vercel" && !args.temporary ? await resolveVercelTarget(project.root, context.env, savedLink) : savedLink

  const interactive = !args.json && interactiveTerminal(context.env)
  if (!args.yes) {
    if (!interactive) {
      throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] `vitehub deploy` publishes the app and was not confirmed. Without a terminal, pass --yes." }), setupExitCodes.inputNeeded, { rerun: rerunCommand(args) })
    }
    if (!await confirmDeploy(link?.project.name ?? basename(project.root), host, args.preview)) {
      throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] The deploy was not confirmed. Nothing was deployed." }), setupExitCodes.error)
    }
  }

  const provisioned = args.provision && !args.temporary && !args.preview
    ? await provisionForDeploy({ build: args.build, credentials, host, json: args.json, link, rerun: rerunCommand(args, { provision: false }), yes: args.yes }, context)
    : undefined

  const checkouts = args.push && !args.preview ? await prepareDeployCheckouts(project.root, context) : undefined
  if (!link && !args.temporary) writeSeparateResourcesNote(context, host, links)
  if (args.build) await build(project, host, context, { migrate: !args.preview && !args.temporary })
  const built = await readBuildOutput(project.root, host)
  const preview = args.preview ? await checkPreviewResources(host, built, args.allowShared, context) : undefined
  const output = preview ? consumePreview(preview) : built
  const projectName = link?.project.name ?? output.identityName
  if (!args.temporary && savedLink && link && output.identityName && output.identityName !== link.project.name) writeLinkedNameNote(context, host, link, output.identityName)
  if (!projectName) throw setupFailure(cliErrorDiagnostics.SETUP_LINK_NAME_REQUIRED(), setupExitCodes.inputNeeded, { missing: [{ field: "project" }], rerun: "vitehub link --project <name>" })
  const deployLink = host === "vercel" && !args.temporary ? link ?? vercelDeployLink(projectName, context.env) : link
  const secrets = credentials.ok ? [credentials.token] : []
  const run = createDeployRun(context.stderr, secrets)
  const consoleStep = args.console && !args.temporary && readsConsoleKey(output.env) ? await openDeployConsole(context) : undefined
  const availableConsole = consoleStep === "unavailable" ? undefined : consoleStep
  const env = await checkDeployEnv({
    context,
    ...(availableConsole ? { consoleKeys: availableConsole.keys } : {}),
    deferConsoleKey: !!consoleStep && !args.preview,
    entries: output.env,
    envDir: output.envDir,
    host,
    interactive,
    link: args.temporary ? undefined : deployLink,
    outputDir: output.outputDir,
    preview: args.preview,
    pushEnv: args.pushEnv,
    root: project.root,
    run,
    secrets,
    yes: args.yes,
  })
  const deployContext: DeployContext = {
    commit: await readDeployCommit(run, project.root, context.env),
    credentials,
    env: context.env,
    fetch: context.fetch ?? globalThis.fetch,
    link: deployLink,
    outputDir: output.outputDir,
    preview: args.preview,
    projectName,
    root: project.root,
    run,
    secrets,
    temporary: args.temporary,
    upload: env.upload,
  }
  const adapter = await hostAdapter(host, deployContext)
  await env.apply()
  const checkPaths = args.check ? output.deploy.check : []
  const previous = checkPaths.length && !args.preview && !args.temporary ? await previousDeployment(project.root, link, credentials, context, run) : undefined
  let result = await adapter.deploy()
  if (!args.temporary) {
    if (!savedLink) await recordLink(project.root, host, result, projectName)
    await ensureViteHubGitignore(project.root, host)
  }
  const consoleDeploy = availableConsole && !args.preview ? await deployConsole(availableConsole, result, { context, deployContext, host, onHost: env.onHost, projectName }) : undefined
  if (consoleDeploy) result = consoleDeploy.result
  const linkedConsole = consoleDeploy?.output
  if (checkPaths.length && !result.url) context.stderr.write(`Deploy checks skipped: ${host} reported no URL to request, such as a workers.dev URL, a custom domain, or a \`<host>/*\` route. The deploy is done.\n`)
  const checks = checkPaths.length && result.url ? await runDeployChecks(result.url, checkPaths, deployContext.fetch) : undefined

  const deployed: SetupDeployOutput = {
    host,
    ...(preview ? { previewResources: preview.resources } : {}),
    ...(result.url ? { url: result.url } : {}),
    ...(result.deploymentId ? { deploymentId: result.deploymentId } : {}),
    ...(result.version ? { version: result.version } : {}),
    ...(result.claim ? { temporary: { claimUrl: result.claim.url, ...(result.claim.expiresAt ? { expiresAt: result.claim.expiresAt } : {}) } } : {}),
    ...(deployContext.commit ? { commit: deployContext.commit } : {}),
    env: env.output,
    ...(provisioned ? { provision: provisioned } : {}),
    ...(checks ? { checks } : {}),
    ...(linkedConsole ? { console: linkedConsole } : {}),
  }
  if (checks?.some(check => !check.ok)) throw checkFailed(deployed, host, previous, projectName, link, result, args.preview)
  if (!args.json) writeDeployed(deployed, projectName, context)
  const pushed = checkouts ? await pushCheckouts(checkouts, deployed, args, context) : deployed
  const indexNowConfig = args.indexNow && !args.preview && !args.temporary ? output.deploy.indexNow : undefined
  if (indexNowConfig && !result.url) context.stderr.write(`IndexNow: nothing was sent, because ${host} reported no URL for this deploy.\n`)
  const indexNow = indexNowConfig && result.url ? await submitIndexNow(indexNowConfig, deployContext.fetch) : undefined
  if (indexNow && !args.json) context.stderr.write("submitted" in indexNow ? `IndexNow: sent ${indexNow.submitted} URLs (${indexNow.status}).\n` : `IndexNow: nothing was sent. ${indexNow.error} The deploy is done.\n`)
  const final = indexNow ? { ...pushed, indexNow } : pushed
  if (args.json) writeSetupJson(context, final)
  return setupExitCodes.done
}

function writeLinkedNameNote(context: Pick<ViteHubCliContext, "stderr">, host: DeployHost, link: SetupLink, built: string): void {
  const linked = JSON.stringify(link.project.name)
  const buildName = JSON.stringify(built)
  const selector = { cloudflare: "account-id", deno: "organization", netlify: "team-slug", vercel: "team-id" }[host]
  const account = host === "netlify" ? undefined : link.account?.id
  const placeholder = `<${selector}>`
  const command = `vitehub link --host ${host} --project ${shellQuote(built)} --account ${account ? shellQuote(account) : placeholder}${host === "deno" ? "" : " --create"}`
  const chooseAccount = account ? "" : ` Replace ${placeholder} with the ${host} ${selector.replaceAll("-", " ")} you want to use.`
  const createFirst = host === "deno" ? "create the app in Deno Deploy first, then " : ""
  context.stderr.write(`[vitehub] Deploying to the ${host} project ${linked} of .vitehub/link.json. The build names the app ${buildName}, but the link wins. To deploy to ${buildName}, ${createFirst}run \`${command}\` and deploy again.${chooseAccount} To keep ${linked}, set \`name: ${linked}\` in the ViteHub options.\n`)
}

async function deployConsole(step: DeployConsole, initial: DeployResult, options: { context: ViteHubCliContext, deployContext: DeployContext, host: DeployHost, onHost: ReadonlySet<string>, projectName: string }) {
  const { context, deployContext, host } = options
  const productionUrl = (result: DeployResult) => host === "vercel" ? result.productionUrl : result.url
  const url = productionUrl(initial)
  if (!url) {
    context.stderr.write(`The app was not linked in the Console, because ${host} reported no production URL. Run \`vitehub apps link <url>\` with the production URL of the app.\n`)
    return
  }
  let result = initial
  const output = await linkDeployedApp({
    console: step,
    context,
    label: options.projectName,
    onHost: options.onHost,
    async setKey(name, value) {
      const link = deployContext.link ?? (await readSetupLinks(deployContext.root)).targets.find(target => target.host === host)
      if (!link) throw cliErrorDiagnostics.SETUP_ENV_VALUE_UNSUPPORTED({ host, name, reason: "The project has no host target in .vitehub/link.json." })
      const hostEnv = hostEnvs[host]({ env: context.env, fetch: deployContext.fetch, link, root: deployContext.root, run: deployContext.run, secrets: deployContext.secrets, target: "production" })
      await hostEnv.setSecret(name, value, { secret: host === "cloudflare" })
      if (host === "cloudflare") {
        const { version: _version, ...live } = result
        result = live
      }
      else {
        context.stderr.write(`Deploying again, so ${host} reads ${name}.\n`)
        result = await (await hostAdapter(host, { ...deployContext, link, upload: {} })).deploy()
      }
      return productionUrl(result)
    },
    url,
  })
  return { output, result }
}

type PreviousDeployment = { deployment: HostDeployment | undefined } | { failed: string }

async function previousDeployment(root: string, link: SetupLink | undefined, credentials: HostCredentials, context: ViteHubCliContext, run: DeployRun): Promise<PreviousDeployment> {
  if (!link) return { failed: "the project was not linked before this deploy." }
  if (!credentials.ok) return { failed: `deploy used the saved ${link.host} CLI login, which gives no API token.` }
  try {
    return { deployment: await readLiveDeployment(root, link, credentials, context, run) }
  }
  catch (error: unknown) {
    return { failed: error instanceof Error ? error.message : String(error) }
  }
}

function checkFailed(deployed: SetupDeployOutput, host: DeployHost, previous: PreviousDeployment | undefined, projectName: string, link: SetupLink | undefined, result: DeployResult, preview: boolean): SetupFailure {
  const rollback = preview
    ? { note: "This was a preview deploy, so production did not change." }
    : rollbackFor(host, {
        previous: previous && "deployment" in previous ? previous.deployment : undefined,
        projectName: link?.project.name ?? result.project?.name ?? projectName,
        ...(previous && "failed" in previous ? { lookupFailed: previous.failed } : {}),
        ...(host === "netlify" && (link?.project.id ?? result.project?.id) ? { siteId: link?.project.id ?? result.project?.id } : {}),
      })
  const failure = cliErrorDiagnostics.SETUP_DEPLOY_CHECK_FAILED({ failed: formatFailedChecks(deployed.checks ?? []), rollback: rollback.command ? `Run \`${rollback.command}\` to put the previous deployment back on production.` : rollback.note, url: deployed.url })
  return setupFailure(failure, setupExitCodes.error, { data: { ...deployed, rollback } })
}

export const deployCommand: ViteHubCliCommand = {
  description: "Deploy the app to a linked host with your local login. It first creates the missing host resources, builds the app, and checks its env. --host picks the host. Pushes the checkout folders of vitehub.lock.",
  name: "deploy",
  run: async (args, context) => {
    const json = args.includes("--json")
    try {
      const parsed = readDeployArgs(args)
      if (parsed.help) {
        context.stdout.write(`Usage: ${usage}\n\n${deployCommand.description}\n\n${help}`)
        return setupExitCodes.done
      }
      return await runDeploy(parsed, context)
    }
    catch (error: unknown) {
      return writeSetupError(context, json, error)
    }
  },
  usage,
}
