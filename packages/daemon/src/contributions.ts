import { existsSync } from "node:fs"
import { isAbsolute } from "node:path"

import { collectContributions } from "@vite-hub/internal/contributions"

import { daemonErrors } from "./errors.ts"

import type { CollectedContribution, ContributingPlugin, Contribution, ContributionContext } from "@vite-hub/internal/contributions"

/**
 * A Daemon that another package adds from its Vite plugin, such as the Discord Gateway of a Channel. The Daemon plugin
 * merges it with the discovered files, so the Nitro plugin, the Cloudflare Durable Object, the Vercel files, inspection,
 * and the CLI treat it like `server/daemons/<name>.ts`.
 *
 * `definition.module` must be an absolute file path, and the module must `export default` a Daemon Definition.
 */
export type DaemonContribution = Contribution

/** A Vite plugin that contributes Daemons through `vitehub.daemons`. */
export type DaemonContributingPlugin = ContributingPlugin<"daemons", DaemonContribution>

const daemonNamePattern = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/i

function invalid(message: string): Error {
  return daemonErrors.DAEMON_DEFINITION_INVALID({ message })
}

/**
 * Collects `vitehub.daemons` contributions from Vite plugins. An invalid entry, or two entries with one name, fail with
 * `DAEMON_DEFINITION_INVALID`.
 */
export async function collectDaemonContributions(plugins: readonly unknown[] | undefined, context: ContributionContext): Promise<CollectedContribution[]> {
  const contributions = await collectContributions(plugins, {
    checkName: name => daemonNamePattern.test(name)
      ? undefined
      : "`name` must be letters, numbers, dots, underscores, dashes, and slashes, for example \"discord-gateway/support\".",
    context,
    duplicate: invalid,
    invalid,
    key: "daemons",
    kind: "Daemon",
  })
  for (const { definition, name, plugin } of contributions) {
    const prefix = `[vitehub] Plugin ${JSON.stringify(plugin)} contributed the Daemon ${JSON.stringify(name)}:`
    if (!isAbsolute(definition.module)) throw invalid(`${prefix} \`definition.module\` must be an absolute file path.`)
    if (definition.export !== "default") throw invalid(`${prefix} the Daemon must be the default export of its module.`)
    if (!existsSync(definition.module)) throw invalid(`${prefix} the module does not exist: ${definition.module}`)
  }
  return contributions
}
