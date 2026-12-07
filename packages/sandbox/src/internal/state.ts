import type { SandboxConfigDriver } from "../use-sandbox.ts"

let configuredDriver: SandboxConfigDriver | undefined

export function setSandboxDriver(driver: SandboxConfigDriver | undefined): void {
  configuredDriver = driver
}

export function getSandboxDriver(): SandboxConfigDriver | undefined {
  return configuredDriver
}
