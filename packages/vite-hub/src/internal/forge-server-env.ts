import { contributeServerEnv } from "@vite-hub/internal/build/vite"
import { forgeEnv } from "@vite-hub/internal/forge"

import type { PackageServerEnvField } from "@vite-hub/internal/build/vite"
import type { Plugin } from "vite"

import { isPackageInstalledInApp } from "./optional-owners.ts"

/** The GitHub fields that `useForge()` reads. GitHub is its default Forge. A GitHub webhook secret belongs to its reader. */
const githubFields = ["appId", "privateKey", "privateKeyPath", "installationId", "appOwner", "appInstallations", "token", "baseUrl"] as const

/**
 * Declares the GitHub Server Env of `useForge()` when the app installs `@vite-hub/forge`, so Setup pages show it.
 * Channels declare the Env of the other Forges that they use.
 */
export function forgeServerEnvPlugin(): Plugin {
  return {
    name: "vite-hub/forge-server-env",
    enforce: "pre",
    config(config) {
      if (!isPackageInstalledInApp(config.root ?? process.cwd(), "@vite-hub/forge")) return
      contributeServerEnv(config, "github", Object.fromEntries(githubFields.map((key): [string, PackageServerEnvField] => {
        const field = forgeEnv.github[key]
        return [key, { names: field.names, secret: field.secret === true, description: field.description }]
      })))
    },
  }
}
