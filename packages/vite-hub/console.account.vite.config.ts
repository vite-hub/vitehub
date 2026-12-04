import nuxtUI from "@nuxt/ui/vite";
import ui from "@vite-hub/ui/vite";
import vue from "@vitejs/plugin-vue";
import { renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { bundledLanguagesInfo } from "shiki/langs";
import { defineConfig } from "vite";

import type { Plugin } from "vite";

import { consoleAppConfig } from "./src/console/app.config";
import { consoleContributedSectionIcons } from "./src/console/contributions";
import { consoleDocumentMetadata } from "./src/console/document-metadata";

const clientRoot = resolve(import.meta.dirname, "src/console/runtime/client");
const entry = resolve(import.meta.dirname, "src/console/hosted/account.html");
const outDir = resolve(import.meta.dirname, ".vitehub/console-account");

const consoleShikiId = "\0vitehub-console-shiki";

function consoleShiki(): Plugin {
  const aliases = Object.fromEntries(bundledLanguagesInfo.flatMap(info => (info.aliases ?? []).map(alias => [alias, info.id])));
  const names = bundledLanguagesInfo.flatMap(info => [info.id, ...(info.aliases ?? [])]);
  const languages = resolve(clientRoot, "highlight-languages.ts");
  return {
    name: "vitehub-console-shiki",
    enforce: "pre",
    resolveId: { filter: { id: /^shiki$/ }, handler: () => consoleShikiId },
    load: {
      filter: { id: /^\0vitehub-console-shiki$/ },
      handler: () => `import { createBundledHighlighter } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { consoleHighlightLanguages } from ${JSON.stringify(languages)};
export * from "shiki/core";
export { createJavaScriptRegexEngine } from "shiki/engine/javascript";
export { createOnigurumaEngine } from "shiki/engine/oniguruma";
const aliases = ${JSON.stringify(aliases)};
const plain = name => async () => ({ default: [{ name, scopeName: \`text.plain.\${name}\`, patterns: [] }] });
export const bundledLanguages = Object.fromEntries(${JSON.stringify(names)}.map((name) => {
  const id = aliases[name] ?? name;
  return [name, Object.hasOwn(consoleHighlightLanguages, id) ? consoleHighlightLanguages[id] : plain(name)];
}));
export const createHighlighter = createBundledHighlighter({ engine: createJavaScriptRegexEngine, langs: bundledLanguages, themes: {} });
`,
    },
  };
}

const katexStyleImport = /^@import\s+["']katex\/dist\/katex\.min\.css["'];?\s*$/m;

export default defineConfig({
  base: "/",
  resolve: {
    alias: {
      "@vite-hub/kit/styles/tailwind.css": resolve(import.meta.dirname, "../kit/src/styles/tailwind.css"),
      "vite-hub/agent/vue": resolve(import.meta.dirname, "../agent/src/vue.ts"),
      "vite-hub/source/client": resolve(import.meta.dirname, "../source/src/client.ts"),
      "shiki/wasm": resolve(clientRoot, "shiki-wasm.ts"),
      "vue-router": resolve(import.meta.dirname, "node_modules/vue-router"),
    },
    dedupe: ["vue", "vue-router"],
  },
  publicDir: false,
  plugins: [
    {
      name: "vitehub-console-deferred-katex-styles",
      enforce: "pre",
      transform(code, id) {
        if (/[\\/]ui[\\/]dist[\\/]styles\.css$/.test(id)) return code.replace(katexStyleImport, "");
        if (/[\\/]katex[\\/]dist[\\/]katex\.min\.css$/.test(id)) {
          return code.replace(/,url\(fonts\/[\w-]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, "");
        }
      },
    },
    consoleShiki(),
    vue(),
    nuxtUI({
      colorMode: false,
      dts: false,
      experimental: { componentDetection: true },
      scanPackages: ["@vite-hub/ui"],
      icon: {
        clientBundle: {
          icons: [...consoleContributedSectionIcons],
          scan: {
            globInclude: ["src/console/**/*.{js,ts,vue}"],
          },
        },
      },
      ui: consoleAppConfig,
    }),
    ...ui({ comark: false }),
    {
      name: "vitehub-console-account",
      transformIndexHtml: html => html.replace("<!--vitehub-console-metadata-->", consoleDocumentMetadata.trim()),
      closeBundle() {
        renameSync(resolve(outDir, "src/console/hosted/account.html"), resolve(outDir, "index.html"));
        rmSync(resolve(outDir, "src"), { force: true, recursive: true });
      },
    },
  ],
  build: {
    assetsInlineLimit: filePath => /\.(?:woff2?|ttf|otf)$/.test(filePath) ? true : undefined,
    emptyOutDir: true,
    outDir,
    rolldownOptions: {
      input: { index: entry },
      output: {
        assetFileNames: "assets/[name]-[hash][extname]",
        chunkFileNames: "assets/chunks/[name]-[hash].js",
        codeSplitting: { groups: [{ name: "vueuse", test: /[\\/]@vueuse[\\/]core[\\/]/ }] },
        entryFileNames: "assets/console-[hash].js",
      },
    },
  },
});
