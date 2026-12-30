/**
 * Resolve the Driver once per operation. Pass the configured launcher and
 * its arguments separately so SSH and Sandbox wrappers use the same argv.
 */
import { getHarness, type Harness, type HarnessInspection, type HarnessLaunch } from "ai-harnesses"
import { parseCodexArgs } from "./codex-launch-args.ts"
import { codexLaunchArgsEnv, providerHarnessProfile, type ProviderHarness } from "./provider-profiles.ts"

type DriverHarness = Harness<HarnessLaunch, HarnessInspection>

export function driverCommand(settings: Record<string, unknown>) {
  const command = settings.binaryPath ?? settings.commandPath
  return typeof command === "string" && command.trim() ? command : undefined
}

function launch(driver: ProviderHarness, { settings, environment }: HarnessLaunch) {
  const { home } = providerHarnessProfile(driver)
  const { homePath, launchArgs } = settings
  const override = driver === "codex" ? environment[codexLaunchArgsEnv]?.trim() : undefined
  return {
    command: driverCommand(settings),
    args: parseCodexArgs(override || (typeof launchArgs === "string" ? launchArgs : "")).tokens,
    environment: home && typeof homePath === "string" && homePath.trim() ? { ...environment, [home.env]: homePath } : environment,
  }
}

export function driverHarness(driver: ProviderHarness): DriverHarness {
  const harness = getHarness(driver)
  return {
    inspect: options => harness.inspect({ ...options, ...launch(driver, options) }),
    open: options => harness.open({ ...options, ...launch(driver, options) }),
  }
}
