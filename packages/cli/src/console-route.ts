import type { ViteHubCliConsoleRoute, ViteHubCliContext } from "@vite-hub/internal/cli"

/** The Console route for a call on `url` after `vitehub login`, or nothing when the CLI calls the app directly. Never throws. */
export async function throughConsole(url: string, context: Pick<ViteHubCliContext, "cwd" | "env" | "fetch" | "stderr">, signal: AbortSignal): Promise<ViteHubCliConsoleRoute | undefined> {
  if (Object.keys(context.env).some(name => name.startsWith("VITEHUB_CONSOLE_PRIVATE_KEY_") && context.env[name])) return
  const warnDiscoveryFailed = () => {
    context.stderr.write("Warning: Console discovery failed. The CLI will call the app directly if time remains.\n")
  }
  try {
    const [{ consoleTeamVariable, selectConsole }, { consoleClient }] = await Promise.all([import("./setup/console-auth.ts"), import("./setup/console-apps.ts")])
    const { credential } = await selectConsole(context, undefined, signal)
    if (!credential) return
    const { body } = await consoleClient(context, credential, signal).request("/api/projects")
    signal.throwIfAborted()
    if (!Array.isArray(body.projects)) {
      warnDiscoveryFailed()
      return
    }
    if (body.cliForwarding !== true) return
    const projects: unknown[] = body.projects
    for (const project of projects) {
      if (project === null || typeof project !== "object") continue
      const { id, publicKey, url: linked } = project as Record<string, unknown>
      if (typeof id === "string" && id && typeof publicKey === "string" && publicKey && typeof linked === "string" && sameApp(linked, url)) {
        const team = context.env[consoleTeamVariable]?.trim()
        return { authorization: `Bearer ${credential.token}`, target: `${credential.origin}/p/${encodeURIComponent(id)}`, ...(team ? { team } : {}) }
      }
    }
  }
  catch {
    warnDiscoveryFailed()
  }
}

function sameApp(linked: string, url: string): boolean {
  const key = (value: string) => {
    const parsed = new URL(value)
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`
  }
  try {
    return key(linked) === key(url)
  }
  catch {
    return false
  }
}
