import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import { defineConfig } from "vite-plus";

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports";

import { filesSdkDriverPeers } from "./src/internal/files-sdk-peers.ts";

const bundledFilesSdkDrivers = new Set([
  "azure",
  "fs",
  "gcs",
  "minio",
  "s3",
]);

const privateEntries = new Set(["./config", "./drivers/vercel-bundled", "./errors", "./operations", "./runtime/signed", "./runtime/storage", "./storage"]);

const filesSdkProviderPeers = [...new Set(Object.values(filesSdkDriverPeers).flat())].sort();

const vercelOidcTokenReader = fileURLToPath(new URL(
  "get-vercel-oidc-token-with-refresh.js",
  pathToFileURL(createRequire(import.meta.resolve("@vercel/blob")).resolve("@vercel/oidc")),
));

export default defineConfig({
  pack: {
    ...packDefaults,
    alias: {
      "@vercel/oidc": vercelOidcTokenReader,
      "async-retry": fileURLToPath(new URL("./src/internal/vercel-retry.ts", import.meta.url)),
      "is-buffer": fileURLToPath(new URL("./src/internal/vercel-is-buffer.ts", import.meta.url)),
      throttleit: fileURLToPath(new URL("./src/internal/vercel-throttle.ts", import.meta.url)),
      undici: fileURLToPath(new URL("./src/internal/vercel-fetch.ts", import.meta.url)),
    },
    copy: [{ from: "src/virtual-module.d.ts", to: "dist" }],
    deps: {
      neverBundle: ["vite", "vue", "sharp", "@cf-wasm/photon", "@vercel/nft", "@vite-hub/blob", "@vite-hub/blob/runtime/state", ...filesSdkProviderPeers],
      alwaysBundle: [
        /^@vite-hub\/internal/,
        /^@vite-hub\/netlify-blobs-runtime$/,
        /^@vercel\/blob/,
        /^files-sdk(?:\/|$)/,
      ],
      onlyBundle: false,
    },
    plugins: [{
      name: "blob-lazy-provider-imports",
      transform(code, id) {
        if (!/[/\\]files-sdk[/\\]dist[/\\].*\.js$/.test(id)) return
        let result = code
        for (const statement of this.parse(code).body.reverse()) {
          if (statement.type !== "ImportDeclaration" || !filesSdkProviderPeers.some(peer => peer === statement.source.value)) continue
          const bindings = statement.specifiers.map(specifier => {
            if (specifier.type !== "ImportSpecifier" || specifier.imported.type !== "Identifier") {
              throw new Error(`Unexpected provider import in ${id}`)
            }
            return `${specifier.imported.name}: ${specifier.local.name}`
          })
          const load = `const { ${bindings.join(", ")} } = await import(${JSON.stringify(statement.source.value)});`
          result = result.slice(0, statement.start) + load + result.slice(statement.end)
        }
        if (result !== code) return result
      },
    }, {
      name: "blob-virtual-declarations",
      generateBundle(_options, bundle) {
        const chunk = bundle["virtual.d.ts"]
        if (chunk?.type === "chunk") {
          chunk.code = `/// <reference path="./virtual-module.d.ts" />\n${chunk.code}`
        }
      },
    }],
    entry: [
      "src/cli.ts",
      "src/client.ts",
      "src/capabilities.ts",
      "src/config.ts",
      "src/durability.ts",
      "src/errors.ts",
      "src/storage.ts",
      "src/types.ts",
      "src/drivers/azure.ts",
      "src/drivers/cloudflare.ts",
      "src/drivers/cloudflare-native.ts",
      "src/drivers/fs.ts",
      "src/drivers/gcs.ts",
      "src/drivers/minio.ts",
      "src/drivers/netlify-blobs.ts",
      "src/drivers/s3.ts",
      "src/drivers/vercel.ts",
      "src/drivers/vercel-bundled.ts",
      "src/index.ts",
      "src/internal/vercel-blob.ts",
      "src/media.ts",
      "src/nuxt-image.ts",
      "src/operations.ts",
      "src/vite.ts",
      "src/runtime/signed.ts",
      "src/runtime/state.ts",
      "src/runtime/storage.ts",
      "src/served.ts",
      "src/virtual.ts",
      "src/vue.ts",
    ],
    exports: {
      customExports(exports) {
        return normalizePackageExports(Object.fromEntries(
          Object.entries(exports)
            .filter(([key]) => !privateEntries.has(key))
            .map(([key, value]) => {
              const driver = key.match(/^\.\/drivers\/(.+)$/)?.[1];
              if (!driver || !bundledFilesSdkDrivers.has(driver) || typeof value !== "string") {
                return [key, value];
              }
              return [
                key,
                {
                  types: value.replace(/\.js$/, ".d.ts"),
                  default: value,
                },
              ];
            }),
        ));
      },
      inlinedDependencies: false,
    },
  },
});
