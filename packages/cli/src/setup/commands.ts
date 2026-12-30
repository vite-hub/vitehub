/**
 * Lightweight setup command registry. Each entry carries only its CLI metadata and lazily imports
 * its implementation module on `run()`, keeping CLI cold start free of Babel, Valibot, host SDKs,
 * and deployment adapters until a specific command executes.
 */
import type { ViteHubCliCommand } from "@vite-hub/internal/cli"

function lazyCommand(meta: Omit<ViteHubCliCommand, "run">, load: () => Promise<ViteHubCliCommand>): ViteHubCliCommand {
  return {
    ...meta,
    run: async (args, context) => await (await load()).run(args, context),
  }
}

function lazyConsoleCommand(name: string, description: string): ViteHubCliCommand {
  return {
    description,
    group: "console",
    name,
    run: async (args, context) => await (await import("./console-operations.ts")).runConsoleCommand(name, args, context),
    usage: `vitehub ${name} <command> [flags]`,
  }
}

/** The setup commands. They run before the CLI loads the project config. */
export const setupCommands: readonly ViteHubCliCommand[] = [
  lazyCommand({
    description: "Create a ViteHub app in a folder, or set up an existing Vite or Nuxt app. Pick a host and features. --template starts a new app from a ViteHub template. --from starts from a browser demo URL or a .zip.",
    name: "init",
    usage: "vitehub init <dir> --host <host> --features <id,id,...> [--option <feature.key=value>]... [--framework vite|nuxt] [--nuxt-nightly] [--pm pnpm|npm|yarn|bun] [--no-install] [--dry-run] --yes [--json]\n       vitehub init <dir> --template starter|cms|dashboard|agent|jobs|calories|email-labeller|my-pull-requests [--pm pnpm|npm|yarn|bun] [--no-install] [--dry-run] --yes [--json]\n       vitehub init <dir> --from <url|file.zip> [--pm pnpm|npm|yarn|bun] [--no-install] [--dry-run] --yes [--json]",
  }, () => import("./init.ts").then(module => module.initCommandDefinition)),
  lazyCommand({
    description: "Turn on features. It edits vitehub() options, installs packages, and creates starter Definitions. Reads the config without running it.",
    name: "add",
    usage: "vitehub add <feature...> [--name <definition>] [--option <key=value>]... [--dry-run] [--yes] [--no-install] [--json]",
  }, () => import("./add.ts").then(module => module.addCommand)),
  lazyCommand({
    description: "Turn off features. It edits vitehub() options, deletes unchanged starter Definitions, and uninstalls unused packages. Reads the config without running it.",
    name: "remove",
    usage: "vitehub remove <feature...> [--dry-run] [--yes] [--keep-files] [--force] [--no-uninstall] [--json]",
  }, () => import("./remove.ts").then(module => module.removeCommand)),
  lazyCommand({
    description: "Update vite-hub and every @vite-hub/* package to the latest npm release. --preview <commit> picks one pkg.pr.new build instead. Reports known breaking changes without editing source or loading the project config. Updates dependencies, overrides, and catalogs in every package of the workspace, then installs.",
    name: "update",
    usage: "vitehub update [--preview <commit>] [--dry-run] [--no-install] [--json]",
  }, () => import("./update.ts").then(module => module.updateCommand)),
  lazyCommand({
    description: "List every ViteHub feature and how each host supports it. Needs no project.",
    name: "catalog",
    usage: "vitehub catalog [--json]",
  }, () => import("./catalog.ts").then(module => module.catalogCommand)),
  lazyCommand({
    description: "Show the host, the features, and the live deployment of this project. It also shows what each enabled feature still needs, and the checkout folders of vitehub.lock. Reads the config without running it. --offline skips the host request.",
    name: "status",
    usage: "vitehub status [--offline] [--json]",
  }, () => import("./basic-commands.ts").then(module => module.statusCommand)),
  lazyCommand({
    description: "Link this project to a project on a host. Each host is one target in .vitehub/link.json, which holds no secret. Linking another host keeps the others. The first host is the default, and --default makes this one the default.",
    name: "link",
    usage: "vitehub link [--host <host>] [--project <name>] [--account <id>] [--create] [--default] [--json]",
  }, () => import("./basic-commands.ts").then(module => module.linkCommand)),
  lazyCommand({
    description: "Remove the link to the host project, or only the target of --host. The project on the host does not change.",
    name: "unlink",
    usage: "vitehub unlink [--host <host>] [--json]",
  }, () => import("./basic-commands.ts").then(module => module.unlinkCommand)),
  lazyCommand({
    description: "Deploy the app to a linked host with your local login. It first creates the missing host resources, builds the app, and checks its env. --host picks the host. Pushes the checkout folders of vitehub.lock.",
    name: "deploy",
    usage: "vitehub deploy [--host <host>] [--preview [--allow-shared <resource>]] [--push-env] [--no-build] [--no-provision] [--no-push] [--no-check] [--no-index-now] [--no-console] [--temporary] [--yes] [--json]",
  }, () => import("./deploy.ts").then(module => module.deployCommand)),
  lazyCommand({
    description: "List the deployments of the linked project, read from the host each time. Marks the one that receives production traffic. --host picks a linked host other than the default.",
    name: "deployments",
    usage: "vitehub deployments [--host <host>] [--limit <n>] [--json]",
  }, () => import("./deployments.ts").then(module => module.deploymentsCommand)),
  lazyCommand({
    description: "Emit or validate an Agent Plugins package. `emit` writes the package served by `servePlugin()` to a directory. `validate` checks a directory, `.tar.gz`, or URL against Agent Plugins 1.0.0 and 1.1.0. Exits with 1 when the package is not valid. Does not load the project config.",
    name: "plugin",
    usage: "vitehub plugin emit --from <url> --out <dir> [--json]\n       vitehub plugin validate <dir|file.tar.gz|url> [--json]",
  }, () => import("./plugin.ts").then(module => module.pluginCommand)),
  lazyCommand({
    description: "Sign in to a ViteHub Console and save an API key for this machine. It uses the device flow. The default Console is https://console.vitehub.dev; --console, VITEHUB_CONSOLE_URL, or console.url in the app config names another.",
    group: "console",
    name: "login",
    usage: "vitehub login [--console <url>] [--no-open] [--json]",
  }, () => import("./console-auth.ts").then(module => module.loginCommand)),
  lazyCommand({
    description: "Revoke the API key of `vitehub login` and remove it from this machine. The Console stops accepting the key.",
    group: "console",
    name: "logout",
    usage: "vitehub logout [--console <url>] [--json]",
  }, () => import("./console-auth.ts").then(module => module.logoutCommand)),
  lazyConsoleCommand("whoami", "Show the person, the key, and the team that Console calls act as. The key is VITEHUB_CONSOLE_TOKEN, else the key of `vitehub login`. A key from `vitehub login` is account-wide: it acts on any team that you are in, the default team of the key unless --team or VITEHUB_CONSOLE_TEAM names one."),
  lazyConsoleCommand("account", "Manage your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`."),
  lazyConsoleCommand("apps", "Manage the apps of your team in the ViteHub Console. You can list, link, check, rename, move, and archive them. Each command matches a tool of the Console MCP. Needs `vitehub login`."),
  lazyConsoleCommand("teams", "List, create, update, archive, and leave your teams in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`."),
  lazyConsoleCommand("trash", "List and restore the apps and teams in the Trash of the ViteHub Console. Each command matches a tool of the Console MCP. Only a person who is signed in to the Console deletes an item forever. Needs `vitehub login`."),
  lazyConsoleCommand("members", "Manage the members of a team in the ViteHub Console. You can list them, change their role, apps, and Console sections, and remove them. Needs `vitehub login`."),
  lazyConsoleCommand("invitations", "Manage the invitations of a team in the ViteHub Console. You can list, create, resend, cancel, and accept them. The Console sends no email: give the invited person the link. Needs `vitehub login`."),
  lazyConsoleCommand("keys", "List, create, and revoke the API keys of your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`."),
  lazyConsoleCommand("mcp-connections", "List and revoke the MCP connections of your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`."),
  lazyConsoleCommand("app-env", "Manage the env values that the ViteHub Console keeps for an app. You can list, set, reveal, and delete them. `vitehub app-env reveal` prints secret values, so only the CLI and the Console have it, not the MCP. `vitehub env` diffs, pushes, and pulls the env of a project. Needs `vitehub login`."),
  lazyConsoleCommand("access", "Manage who can open a site and who can comment on it in the ViteHub Console. The phone link is not available in MCP. Needs `vitehub login`."),
]
