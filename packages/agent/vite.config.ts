import { defineConfig } from "vite-plus";
import { isBuiltin } from "node:module";
import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports";

const privateEntryExports = new Set([
  "./internal/workspace/internal/runtime/hosted",
  "./internal/workspace/internal/runtime/hosted-vercel-blob",
  "./internal/workspace/runtime",
  "./invocations/user-data",
  "./operations",
  "./provider-agent",
  "./runtime/invocations-dev",
  "./runtime/provider-agent-worker",
  "./runtime/recovery-leases",
  "./runtime/registry",
  "./runtime/workflow",
  "./server/registry",
  "./server/workspace",
]);

const bundledPreviewPackages = /^(?:ai-harnesses|@vite-hub\/internal|@agentclientprotocol\/sdk|forges)(?:\/|$)/;
const bundledPreviewImporters = /[\\/]node_modules[\\/](?:@agentclientprotocol[\\/]sdk|forges)[\\/]/;

function alwaysBundle(id: string, importer: string | undefined): boolean {
  if (id === "@vite-hub/database/runtime/libsql-drizzle") return true;
  if (bundledPreviewPackages.test(id)) return true;
  return !!importer && bundledPreviewImporters.test(importer) && !isBuiltin(id);
}

export default defineConfig({
  pack: {
    ...packDefaults,
    outputOptions: {
      codeSplitting: {
        groups: [
          { name: "vitehub-grants", test: /[/\\](?:access-runtime|channel-delivery-ownership)\.ts$/ },
          { includeDependenciesRecursively: false, name: "invocation-rerun", test: /[/\\]src[/\\]invocation-rerun\.ts$/ },
          { includeDependenciesRecursively: false, name: "state-diagnostics", test: /[/\\]src[/\\](?:state-diagnostics|agent-diagnostic-options|lazy-diagnostics)\.ts$/ },
        ],
      },
    },
    deps: {
      alwaysBundle,
      neverBundle: [
        "vite",
        "@cursor/sdk",
        "#vitehub/agent/registry",
        "#vitehub/agent/provider-agent",
        "#vitehub/env/server",
        "@vite-hub/env/internal/access",
        "@vite-hub/env/internal/agent",
        "@vercel/nft",
        "@vite-hub/rate-limit",
        "@vite-hub/connections/server",
        "@vite-hub/workflow",
        /^@vite-hub\/workflow\//,
        "cloudflare:workers",
        /^@chat-adapter\/telegram$/,
        /^evlog(?:\/|$)/,
        /^posthog-node$/,
        /^evalite/,
        /^@emulators\//,
        /^vitest/,
      ],
      onlyBundle: false,
    },
    entry: [
      "src/capabilities.ts",
      "src/channels.ts",
      "src/durability.ts",
      "src/test/emulate-models.ts",
      "src/index.ts",
      "src/messages.ts",
      "src/internal/workspace/internal/runtime/hosted.ts",
      "src/internal/workspace/internal/runtime/hosted-vercel-blob.ts",
      "src/internal/workspace/runtime.ts",
      "src/env-identity.ts",
      "src/mcp.ts",
      "src/process.ts",
      "src/provider-agent.ts",
      "src/cloudflare.ts",
      "src/cli.ts",
      "src/eval.ts",
      "src/observability.ts",
      "src/observability/host.ts",
      "src/observability/posthog.ts",
      "src/operations.ts",
      "src/pack.ts",
      "src/page.ts",
      "src/invocations/index.ts",
      "src/internal/agent-emulator-cli.ts",
      "src/internal/agent-invocations-cli.ts",
      "src/internal/default-invocations.ts",
      "src/internal/default-invocations-core.ts",
      "src/internal/default-invocations-libsql.ts",
      "src/invocations/app.ts",
      "src/invocations/database.ts",
      "src/invocations/drizzle.ts",
      "src/invocations/install.ts",
      "src/invocations/postgres.ts",
      "src/invocations/user-data.ts",
      "src/state.ts",
      "src/state/postgres.ts",
      "src/cloudflare/state.ts",
      "src/cloudflare/tracing.ts",
      "src/runtime/registry.ts",
      "src/runtime/invocations-dev.ts",
      "src/runtime/recovery-leases.ts",
      "src/runtime/provider-agent-worker.ts",
      "src/runtime/workflow.ts",
      "src/server.ts",
      "src/sessions.ts",
      "src/server/internal.ts",
      "src/server/registry.ts",
      "src/server/workspace.ts",
      "src/test.ts",
      "src/ui.ts",
      "src/ui/vue.ts",
      "src/usage.ts",
      "src/vue.ts",
      "src/react.ts",
      "src/svelte.svelte.ts",
      "src/vite.ts",
    ],
    exports: {
      customExports(exports) {
        return normalizePackageExports(Object.fromEntries(
          Object.entries(exports).filter(([key]) => !privateEntryExports.has(key)).map(([entry, value]) => {
            const key = entry.replace(/\.svelte$/, "");
            if (typeof value !== "string" || !value.endsWith(".js")) {
              return [key, value];
            }
            return [
              key,
              {
                types: value.replace(/\.js$/, ".d.ts"),
                import: value,
              },
            ];
          }),
        ));
      },
      inlinedDependencies: false,
    },
  },
});
