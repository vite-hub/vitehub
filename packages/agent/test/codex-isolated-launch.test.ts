import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { codexDriver, defineAgent, runAgent } from "../src/index.ts"

it.skipIf(process.platform === "win32").each(["t3", "native"] as const)("keeps isolation settings in the %s app-server argv when the caller overrides launch arguments", async (harness) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-test-codex-argv-"))
  const binaryPath = join(root, "codex.cjs")
  const argsPath = join(root, "argv.json")
  try {
    await writeFile(binaryPath, `#!${process.execPath}
if (process.argv.includes("--version")) console.log("codex-cli 0.173.0")
if (process.argv.includes("app-server")) require("node:fs").writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify(process.argv.slice(2)))
`, { mode: 0o700 })
    const agent = defineAgent({ runtime: false, driver: codexDriver({
      harness, isolated: true,
      env: { T3CODE_CODEX_LAUNCH_ARGS: '-c \'model_reasoning_summary="auto"\'' },
      providerSettings: { binaryPath, launchArgs: '-c \'model_reasoning_summary="detailed"\'' },
    }) })
    await runAgent(agent, { prompt: "hello", timeout: 10_000 })

    const args = JSON.parse(await readFile(argsPath, "utf8"))
    expect(args).toContain('model_reasoning_summary="auto"')
    expect(args).not.toContain('model_reasoning_summary="detailed"')
    for (const feature of ["plugins", "remote_plugin", "apps", "browser_use", "computer_use", "image_generation"]) {
      expect(args).toContain(`features.${feature}=false`)
    }
    expect(args).toContain("skills.bundled.enabled=false")
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})
