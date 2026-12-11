import { execFileSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cliproxy, google } from "@vite-hub/gateways"
import { getViteHubErrorShape } from "@vite-hub/runtime"
import { serveSsh, sshLaunch } from "@vite-hub/sandbox/ssh"
import { expect, it, vi } from "vitest"
import { agentWithSkills, antigravityDriver, defineAgent } from "../src/index.ts"
import { runAgentForTest } from "../src/test.ts"

it.each([undefined, "https://proxy.example"])("forwards the Google key and inherited Skills through Antigravity SSH and redacts failures (proxy %s)", async baseURL => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agy-ssh-"))
  const hostKeyFile = join(root, "host")
  const identityFile = join(root, "identity")
  const binaryPath = join(root, "agy")
  const apiKey = "only-from-the-gateway"
  vi.stubEnv("GEMINI_API_KEY", undefined)
  vi.stubEnv("GOOGLE_GEMINI_BASE_URL", undefined)
  try {
    for (const path of [hostKeyFile, identityFile]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path])
    await writeFile(binaryPath, `#!/bin/sh
if [ "$1" != acp ]; then echo "agy 1.5.0"; exit 0; fi
[ "$2" = "--gemini-dir" ] && [ "$(cat "$3/config/skills/review/SKILL.md")" = "Review changes." ] || exit 2
[ "$GEMINI_API_KEY" = "${apiKey}" ] || exit 3
[ "$GOOGLE_GEMINI_BASE_URL" = "${baseURL ?? ""}" ] || exit 4
echo "agy rejected $GEMINI_API_KEY $GOOGLE_GEMINI_BASE_URL" >&2
exit 5
`, { mode: 0o700 })
    const server = await serveSsh({ hostKeyFile, authorizedKeyFile: `${identityFile}.pub`, user: "agent", cwd: root, port: 0 })
    try {
      const launch = sshLaunch({ host: "127.0.0.1", port: server.port, user: "agent", identityFile, hostKeyFile: `${hostKeyFile}.pub`, forwardEnvironment: [] })
      const gateway = baseURL ? cliproxy({ apiKey, url: baseURL }) : google({ apiKey })
      const driver = antigravityDriver({ gateway, launch, providerSettings: { binaryPath }, permissions: "allow-all" })
      const parent = agentWithSkills(defineAgent({ driver, runtime: false }), { review: "Review changes." })
      const agent = defineAgent({ extends: parent })
      const result = runAgentForTest(agent, { runtime: "vite", runtimeConfig: {} }, { prompt: "Review." })
      const failure = await result.catch(getViteHubErrorShape)
      expect(failure).toMatchObject({ code: "PROVIDER_LAUNCH_FAILED", details: { exitCode: 5, stderr: baseURL ? "agy rejected [REDACTED] [REDACTED]" : "agy rejected [REDACTED]" } })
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
