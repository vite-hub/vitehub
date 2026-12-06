import type { RenameRow } from "./types.ts"

const driverTypes: readonly (readonly [string, string])[] = [
  ["CloudflareSandboxOptions", "cloudflare"],
  ["CloudflareDurableObjectNamespace", "cloudflare"],
  ["CloudflareSandboxStub", "cloudflare"],
  ["ContainerSandboxCredential", "container"],
  ["ContainerSandboxEgress", "container"],
  ["ContainerSandboxOptions", "container"],
  ["SandboxNetworkPolicy", "container"],
  ["CrabboxOptions", "crabbox"],
  ["TrustedHostOptions", "trusted-host"],
  ["VercelSandboxNetworkPolicy", "vercel"],
  ["VercelSandboxOptions", "vercel"],
  ["VercelSandboxSource", "vercel"],
  ["VercelFileStat", "vercel"],
  ["VercelSandboxCommand", "vercel"],
  ["VercelSandboxCreateOptions", "vercel"],
  ["VercelSandboxInstance", "vercel"],
]

export const sandboxRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "sandbox", name: "resolveSandbox", fix: "Use `useSandbox(id?, { driver, ...definition })`. It opens on the first call, and each operation returns `[error, data]`. Rename `runtime` to `driver`." },
  ...driverTypes.map(([name, driver]): RenameRow => ({ kind: "removed-export", module: "sandbox", name, fix: `Import the type from \`@vite-hub/sandbox/drivers/${driver}\`.` })),
  { kind: "renamed-result-field", module: "sandbox", use: "useSandbox", calls: ["exec"], from: "code", to: "exitCode" },
  { kind: "number-duration", module: "sandbox", call: "sandbox.exec", argument: 2, option: "timeout", unit: "ms" },
  { kind: "number-duration", module: "sandbox", call: "sandbox.spawn", argument: 2, option: "timeout", unit: "ms" },
]
