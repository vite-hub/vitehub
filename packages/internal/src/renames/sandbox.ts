import type { RenameRow } from "./types.ts"

const driverTypes: readonly (readonly [string, string])[] = [
  ["CloudflareSandboxOptions", "cloudflare"],
  ["CloudflareDurableObjectNamespace", "cloudflare"],
  ["CloudflareSandboxStub", "cloudflare"],
  ["ContainerSandboxOptions", "container"],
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
  { kind: "removed-export", module: "sandbox", name: "ContainerSandboxCredential", fix: "Use `SandboxCredential` from `vite-hub/sandbox`. Every driver with `capabilities.credentials` takes it." },
  { kind: "removed-export", module: "sandbox", name: "ContainerSandboxEgress", fix: "Use `SandboxNetworkPolicy` from `vite-hub/sandbox`: `\"none\"` is `\"deny-all\"`, `\"open\"` is `{ allow: [\"*\"] }` (it keeps the credential broker), `\"direct\"` is `\"allow-all\"`, and `{ allow }` stays." },
  { kind: "removed-option", module: "sandbox", call: "useSandbox", name: "egress", fix: "Use `networkPolicy` in the `useSandbox()` options: `\"none\"` is `\"deny-all\"`, `\"open\"` is `{ allow: [\"*\"] }` (it keeps the credential broker), `\"direct\"` is `\"allow-all\"`, and `{ allow }` stays." },
  { kind: "renamed-option", module: "sandbox", call: "useSandbox", from: "cpus", to: "cpu" },
  { kind: "removed-option", module: "sandbox", call: "useSandbox", name: "memoryBytes", fix: "Use `memory` in MiB: `memoryBytes: 4294967296` is `memory: 4096`." },
  { kind: "removed-option", module: "sandbox", call: "useSandbox", name: "resources", fix: "Use `cpu` for the number of vCPUs and `memory` in MiB in the `useSandbox()` options." },
  { kind: "renamed-result-field", module: "sandbox", use: "useSandbox", calls: ["exec"], from: "code", to: "exitCode" },
  { kind: "number-duration", module: "sandbox", call: "sandbox.exec", argument: 2, option: "timeout", unit: "ms" },
  { kind: "number-duration", module: "sandbox", call: "sandbox.spawn", argument: 2, option: "timeout", unit: "ms" },
  { kind: "renamed-method", module: "sandbox", receiver: "files", from: "read", to: "readFile" },
  { kind: "renamed-method", module: "sandbox", receiver: "files", from: "write", to: "writeFile" },
  { kind: "renamed-method", module: "sandbox", receiver: "files", from: "remove", to: "rm" },
  { kind: "renamed-method", module: "sandbox", receiver: "files", from: "move", to: "rename" },
  { kind: "renamed-handle-field", module: "sandbox", use: "useSandbox", receiver: "", from: "files", to: "fs" },
  { kind: "renamed-handle-field", module: "sandbox", use: "useSandbox", receiver: "open()", from: "files", to: "fs" },
  { kind: "renamed-error-code", module: "sandbox", from: "SANDBOX_EXEC_STDIN_UNSUPPORTED", to: ["SANDBOX_OPERATION_UNSUPPORTED"] },
]
