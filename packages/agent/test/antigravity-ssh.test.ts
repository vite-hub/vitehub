import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cliproxy, google } from "@vite-hub/gateways"
import { getViteHubErrorShape } from "@vite-hub/runtime"
import { serveSsh, sshLaunch } from "@vite-hub/sandbox/ssh"
import { expect, it, vi } from "vitest"
import { agentWithSkills, antigravityDriver, defineAgent } from "../src/index.ts"
import { runAgentForTest } from "../src/test.ts"
import { inspectAgentProvider } from "../src/provider-agent.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"
import type { AgentProviderCredentialContext } from "../src/types.ts"

const inspectionContext = (): AgentProviderCredentialContext => ({
  runtime: "unknown", capabilities: {}, memo: (_key, create) => create(), waitUntil: () => undefined,
  context: createAgentInvocationContextStore(), purpose: "inspection",
})

it.skipIf(process.platform === "win32")("finds the host installation with a private Antigravity Home", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agy-local-"))
  try {
    vi.stubEnv("HOME", root)
    vi.stubEnv("PATH", "/usr/bin:/bin")
    const bin = join(root, ".local", "bin")
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, "agy"), '#!/bin/sh\n[ "$1" = --version ] && echo "agy 1.5.0"\nexit 0\n', { mode: 0o700 })
    const gateway = google({ apiKey: "local-probe-key" })
    for (const route of [undefined, gateway]) {
      expect(await inspectAgentProvider({ provider: "antigravity", gateway: route }, inspectionContext())).toMatchObject({ installed: true })
    }
    await expect(inspectAgentProvider({ provider: "antigravity", gateway, env: () => ({ GOOGLE_GEMINI_BASE_URL: "https://proxy.example" }) }, inspectionContext())).rejects.toMatchObject({ code: "AGENT_R0979" })
  }
  finally {
    vi.unstubAllEnvs()
    await rm(root, { force: true, recursive: true })
  }
})

it.skipIf(process.platform === "win32")("checks the executable and requirements through the configured Antigravity launcher", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agy-probe-"))
  try {
    const binaryPath = join(root, "agy")
    await writeFile(binaryPath, '#!/bin/sh\n[ "$1" = --version ] && [ "$GEMINI_API_KEY" = local-probe-key ]\n', { mode: 0o700 })
    const options = {
      provider: "antigravity" as const,
      gateway: google({ apiKey: "local-probe-key" }),
      launch: ({ command }: { command: string }) => ({ command }),
      providerSettings: { binaryPath },
      requirements: ["sh", "vitehub-missing-transport-tool"],
    }
    expect(await inspectAgentProvider(options, inspectionContext())).toMatchObject({ installed: true, missingCommands: ["vitehub-missing-transport-tool"] })
    expect(await inspectAgentProvider({ ...options, requirements: [], providerSettings: { binaryPath: join(root, "missing-agy") } }, inspectionContext())).toMatchObject({ installed: false, readiness: "unavailable" })
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})

it.each([undefined, "https://proxy.example"])("forwards the Google key and inherited Skills through Antigravity SSH and redacts failures (proxy %s)", async baseURL => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agy-ssh-"))
  const hostKeyFile = join(root, "host")
  const identityFile = join(root, "identity")
  const binaryPath = join(root, "agy")
  const apiKey = "only-from-the-gateway"
  const expectedURL = baseURL ?? "https://generativelanguage.googleapis.com"
  vi.stubEnv("GEMINI_API_KEY", undefined)
  vi.stubEnv("GOOGLE_GEMINI_BASE_URL", "https://ambient-proxy.example")
  try {
    for (const path of [hostKeyFile, identityFile]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path])
    await writeFile(binaryPath, `#!/bin/sh
if [ "$1" = --version ]; then
  [ "$GEMINI_API_KEY" = "${apiKey}" ] && [ "$GOOGLE_GEMINI_BASE_URL" = "${expectedURL}" ] || exit 6
  echo "agy 1.5.0"
  exit 0
fi
[ "$1" = acp ] && [ "$2" = "--gemini-dir" ] || exit 2
[ "$GEMINI_API_KEY" = "${apiKey}" ] || exit 3
[ "$GOOGLE_GEMINI_BASE_URL" = "${expectedURL}" ] || exit 4
if [ ! -e "$3/config/skills" ]; then
  read -r request
  id=$(printf '%s' "$request" | grep -o '"id":[0-9]*' | cut -d: -f2)
  printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1,"agentCapabilities":{}}}\n' "$id"
  cat >/dev/null
  exit 0
fi
[ "$(cat "$3/config/skills/review/SKILL.md")" = "Review changes." ] || exit 2
echo "agy rejected $GEMINI_API_KEY $GOOGLE_GEMINI_BASE_URL" >&2
exit 5
`, { mode: 0o700 })
    const server = await serveSsh({ hostKeyFile, authorizedKeyFile: `${identityFile}.pub`, user: "agent", cwd: root, port: 0 })
    try {
      const launch = sshLaunch({ host: "127.0.0.1", port: server.port, user: "agent", identityFile, hostKeyFile: `${hostKeyFile}.pub`, forwardEnvironment: [] })
      const gateway = baseURL ? cliproxy({ apiKey, url: baseURL }) : google({ apiKey })
      const options = { provider: "antigravity" as const, gateway, launch, providerSettings: { binaryPath }, requirements: ["sh", "vitehub-missing-ssh-tool"] }
      expect(await inspectAgentProvider(options, inspectionContext())).toMatchObject({ installed: true, missingCommands: ["vitehub-missing-ssh-tool"] })
      expect(await inspectAgentProvider({ ...options, requirements: [], providerSettings: { binaryPath: join(root, "missing-agy") } }, inspectionContext())).toMatchObject({ installed: false, readiness: "unavailable" })
      const driver = antigravityDriver({ gateway, launch, providerSettings: { binaryPath }, permissions: "allow-all" })
      const parent = agentWithSkills(defineAgent({ driver, runtime: false }), { review: "Review changes." })
      const agent = defineAgent({ extends: parent })
      const result = runAgentForTest(agent, { runtime: "vite", runtimeConfig: {} }, { prompt: "Review." })
      const failure = await result.catch(getViteHubErrorShape)
      expect(failure).toMatchObject({ code: "PROVIDER_LAUNCH_FAILED", details: { exitCode: 5, stderr: "agy rejected [REDACTED] [REDACTED]" } })
      expect(JSON.stringify(failure)).not.toContain(apiKey)
    }
    finally {
      await server.close()
    }
  }
  finally {
    vi.unstubAllEnvs()
    await rm(root, { force: true, recursive: true })
  }
}, 60_000)
