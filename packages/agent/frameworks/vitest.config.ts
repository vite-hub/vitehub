import { fileURLToPath } from "node:url"

import { svelte } from "@sveltejs/vite-plugin-svelte"
import { defineConfig } from "vitest/config"

const shared = {
  plugins: [svelte()],
  resolve: {
    alias: {
      "#vitehub/auth/abilities": fileURLToPath(new URL("../../auth/test/fixtures/abilities.ts", import.meta.url)),
      "#vitehub/auth/client": fileURLToPath(new URL("../../auth/src/runtime/empty-client.ts", import.meta.url)),
    },
    dedupe: ["@ai-sdk/react", "@ai-sdk/svelte", "@ai-sdk/vue", "ai", "react", "react-dom", "svelte", "vue"],
  },
}

const registered = "auth-default.dom.spec.ts"
const dom = {
  ...shared,
  resolve: { ...shared.resolve, conditions: ["browser"] },
}

export default defineConfig({
  test: {
    projects: [
      {
        ...dom,
        test: {
          environment: "happy-dom",
          exclude: [registered, "node_modules/**"],
          include: ["*.dom.spec.ts", "*.dom.spec.tsx"],
          name: "dom",
          server: { deps: { inline: [/svelte/, /better-auth/, /nanostores/] } },
        },
      },
      {
        ...dom,
        resolve: { ...dom.resolve, alias: { ...shared.resolve.alias, "#vitehub/auth/client": fileURLToPath(new URL("./auth-client-registered.ts", import.meta.url)) } },
        test: {
          environment: "happy-dom",
          include: [registered],
          name: "dom-registered-client",
          server: { deps: { inline: [/svelte/, /better-auth/, /nanostores/] } },
        },
      },
      {
        ...shared,
        test: {
          environment: "node",
          include: ["*.server.spec.ts"],
          name: "server",
          server: { deps: { inline: [/svelte/, /better-auth/, /nanostores/] } },
        },
      },
    ],
  },
})
