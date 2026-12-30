import { defineDiagnostics } from "./lazy-diagnostics.ts"
import { agentDocsBase } from "./agent-diagnostic-options.ts"

export const packDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: agentDocsBase,
  codes: {
    AGENT_PACK_CAPABILITY_UNKNOWN: {
      why: ({ name }: { name: string }) => `[vitehub] The Agent pack names the Capability ${JSON.stringify(name)}, and loadPack() has no factory for it.`,
      fix: "Pass a factory for the name in `loadPack(json, { capabilities })`, or seal the pack again without that Capability.",
    },
    AGENT_PACK_HASH_MISMATCH: {
      why: ({ expected, actual }: { expected: string, actual: string }) => `[vitehub] The Agent pack hashes to ${actual}, not to the pinned hash ${expected}. Its content changed, or it is not the pack you reviewed.`,
      fix: "Do not load the pack. Get the pack again from its owner and review it. Pin the new hash in `expectedHash` only after you review it.",
    },
    AGENT_PACK_INVALID: {
      why: ({ problem }: { problem: string }) => `[vitehub] The Agent pack is not valid. ${problem}`,
      fix: "Build the pack with `definePack()` and store it with `JSON.stringify()`. Do not edit the JSON by hand.",
    },
    AGENT_PACK_UNTRUSTED_HOST: {
      why: ({ name }: { name: string }) => `[vitehub] The third-party Agent pack ${JSON.stringify(name)} cannot load for trusted-host, because it would run with the authority of the app.`,
      fix: "Run the pack on an isolated host, such as `vercel`, `cloudflare`, `container`, or `crabbox`. Set `origin: \"first-party\"` only for a pack that your team wrote.",
    },
  },
})
