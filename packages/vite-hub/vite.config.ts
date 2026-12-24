import { resolve } from "node:path";

import { defineConfig } from "vite-plus";
import * as v from "valibot";

import { browserTarget, normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports";
import { end, parseProgram, start } from "@vite-hub/internal/ast";

import frameworkPackageManifest from "./package.json" with { type: "json" };

const motionCoreAlias = { "@vite-hub/ui/motion/core": resolve(import.meta.dirname, "../ui/src/motion-core.ts") };

const manifestStringLeavesSchema: v.GenericSchema<unknown, string[]> = v.lazy(() =>
  v.union([
    v.pipe(
      v.string(),
      v.transform((value) => [value]),
    ),
    v.pipe(
      v.array(manifestStringLeavesSchema),
      v.transform((values) => values.flat()),
    ),
    v.pipe(
      v.record(v.string(), manifestStringLeavesSchema),
      v.transform((value) => Object.values(value).flat()),
    ),
  ]),
);

export function distributionEntriesFromManifest(value: unknown): string[] {
  return [
    ...new Set(
      v
        .parse(manifestStringLeavesSchema, value)
        .filter((target) => target.startsWith("./dist/") && target.endsWith(".js") && !target.endsWith(".iife.js") && target !== "./dist/comments/card.js")
        .map((target) => target.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts")),
    ),
  ].sort();
}

export const distributionBinEntries = Object.fromEntries(
  Object.entries(frameworkPackageManifest.bin).map(([name, target]) => {
    const [entry] = distributionEntriesFromManifest(target);
    if (!entry) throw new TypeError(`Unsupported ViteHub binary target: ${target}`);
    return [name, entry];
  }),
);

const distributionEntries = distributionEntriesFromManifest([
  frameworkPackageManifest.exports,
  frameworkPackageManifest.bin,
]).sort();

const runtimeEntries = [
  ...distributionEntries,
  "src/_internal/auth/internal/server.ts",
  "src/_internal/auth/runtime/server.ts",
  "src/_internal/realtime/internal/server.ts",
  "src/_internal/runtime/browser-errors.ts",
  "src/_internal/runtime/internal/h3.ts",
  "src/_internal/runtime/request-policy.ts",
  "src/_internal/runtime/security.ts",
  "src/error-report.ts",
  "src/internal/agent-invocations-libsql.ts",
  "src/internal/disabled-upstash-driver.ts",
  "src/internal/disabled-redis-driver.ts",
  "src/internal/framework-astro.ts",
  "src/internal/framework-host.ts",
  "src/internal/framework-sveltekit.ts",
  "src/internal/framework-vike.ts",
  "src/internal/framework-waku.ts",
  "src/internal/test-loader.ts",
  "src/internal/test-server.ts",
  "src/_internal/runtime/redirects.ts",
  "src/task/operations.ts",
  "src/cache/operations.ts",
  "src/skills/operations.ts",
  "src/seo/runtime.ts",
  "src/durability/operations.ts",
  "src/comments/realtime.ts",
  "src/comments/runtime/auth.ts",
  "src/connections/agent.ts",
  "src/console/runtime/server/blob.ts",
  "src/console/runtime/server/database.ts",
  "src/console/runtime/server/definitions.ts",
  "src/console/runtime/server/env.ts",
  "src/console/runtime/server/operation-contributions.ts",
  "src/console/runtime/server/site-access-operation.ts",
  "src/agent/console/operations.ts",
  "src/auth/console/operations.ts",
  "src/blob/console/operations.ts",
  "src/content/console/operations.ts",
  "src/database/console/operations.ts",
  "src/env/console/operations.ts",
  "src/logs/console/operations.ts",
  "src/workspace/console/operations.ts",
  "src/console/runtime/server/sections.ts",
  "src/console/auth-types.ts",
  "src/console/runtime/server/access-policy.ts",
  "src/console/runtime/server/agent-console.ts",
  "src/console/runtime/operation-loader.ts",
  "src/console/runtime/hosted-comments-loader.ts",
  "src/console/runtime/server/development.ts",
  "src/console/runtime/server/runtime.ts",
  "src/agent/console/agents.get.ts",
  "src/agent/console/channel-replay.ts",
  "src/database/console/database.get.ts",
  "src/console/runtime/server/definitions.get.ts",
  "src/console/runtime/server/documents.ts",
  "src/agent/console/invocation-capabilities.get.ts",
  "src/console/runtime/server/rpc.ts",
  "src/agent/console/invocation.get.ts",
  "src/agent/console/invocation-workspace.get.ts",
  "src/workspace/console/workspace-files.get.ts",
  "src/agent/console/invocations.get.ts",
  "src/env/console/env.get.ts",
  "src/auth/console/auth.ts",
  "src/console/runtime/server/site-actions.ts",
  "src/console/runtime/server/entry.ts",
  "src/console/runtime/server/entry-site-access.ts",
  "src/console/runtime/server/entry-hosted-comments.ts",
  "src/console/runtime/server/hosted-comments.ts",
  "src/console/runtime/server/site-entry.ts",
  "src/logs/console/logs.get.ts",
  "src/console/runtime/server/sections.get.ts",
  "src/console/runtime/server/setup.ts",
  "src/agent/console/invocations.usage.ts",
  "src/agent/console/traces.ts",
  "src/agent/console/status.get.ts",
  "src/console/runtime/server/pill.ts",
  "src/console/runtime/server/site-visitor.ts",
  "src/console/runtime/server/site.ts",
];

const configurationOwners = /^@vite-hub\/(?:agent|analytics|auth|blob|browser|channels|comments|compress|connections|database|email|i18n|kv|mcp|queue|rate-limit|realtime|sandbox|schedule|web-container|web-push|workflow|workspace)(?:\/|$)/;
const agentDeclarationRoot = `${resolve(import.meta.dirname, "../agent/dist").replaceAll("\\", "/")}/`;

export default defineConfig({
  pack: [
    {
      ...packDefaults,
      copy: [
        { from: "../comments/dist/card.*", to: "dist/comments" },
        { from: "src/cloudflare-prerender.mjs", to: "dist" },
        { from: "src/ui/styles.css", to: "dist/ui" },
        { from: "src/ui/styles/*.css", to: "dist/ui/styles" },
        { from: "templates/cloudflare-types.d.ts", to: "dist" },
        { from: "templates/cloudflare-app-types.d.ts", to: "dist" },
        { from: "templates/cloudflare-workers.d.ts", to: "dist" },
      ],
      deps: {
        neverBundle: ["vite", "#vitehub/console/app", /^@vite-hub\/(?!internal(?:\/|$)|icons$|database\/runtime\/libsql-drizzle$)/],
        alwaysBundle: [/^@vite-hub\/internal/, "@vite-hub/icons", "@vite-hub/database/runtime/libsql-drizzle"],
        onlyBundle: false,
      },
      dts: { entry: runtimeEntries.filter(entry => !["src/index.ts", "src/nuxt.ts"].includes(entry)) },
      plugins: [
        {
          name: "vite-hub-env-config-declarations",
          generateBundle(_options, bundle) {
            for (const file of ["index.d.ts", "env.d.ts"]) {
              const chunk = bundle[file];
              if (chunk?.type === "chunk") chunk.code = `import "@vite-hub/env/vite";\n${chunk.code}`;
            }
          },
        },
      ],
      entry: runtimeEntries,
      exports: {
        exclude: ["bin"],
        bin: distributionBinEntries,
        customExports(exports) {
          delete exports["./console/auth-types"];
          for (const key of Object.keys(exports)) {
            if (key.startsWith("./console/runtime/") || /^\.\/[^/]+\/console\//.test(key) || /^\.\/_?internal\//.test(key)) delete exports[key];
          }
          delete exports["./task/operations"];
          delete exports["./cache/operations"];
          delete exports["./skills/operations"];
          delete exports["./durability/operations"];
          delete exports["./seo/runtime"];
          delete exports["./comments/realtime"];
          delete exports["./comments/runtime/auth"];
          delete exports["./connections/agent"];
          delete exports["./error-report"];
          return normalizePackageExports({
            ...frameworkPackageManifest.exports,
            ...exports,
            "./page/pill.js": { default: "./dist/page/pill.iife.js" },
            "./ui/styles.css": "./dist/ui/styles.css",
            "./ui/styles/chat.css": "./dist/ui/styles/chat.css",
            "./ui/styles/comments.css": "./dist/ui/styles/comments.css",
            "./ui/styles/core.css": "./dist/ui/styles/core.css",
            "./ui/styles/primitive-rail.css": "./dist/ui/styles/primitive-rail.css",
            "./ui/styles/review.css": "./dist/ui/styles/review.css",
            "./ui/styles/workspace.css": "./dist/ui/styles/workspace.css",
            "./tsconfig": "./tsconfig.json",
          });
        },
        inlinedDependencies: false,
      },
    },
    {
      clean: false,
      entry: { index: "src/index.ts", nuxt: "src/nuxt.ts" },
      tsconfig: "tsconfig.build.json",
      treeshake: { moduleSideEffects: false },
      dts: { tsconfig: "tsconfig.declarations.json", emitDtsOnly: true },
      plugins: [{
        name: "vite-hub-agent-configuration-declarations",
        transform: {
          order: "pre",
          handler(code, id) {
            if (!id.replaceAll("\\", "/").startsWith(agentDeclarationRoot) || !id.endsWith(".d.ts")) return;
            const augmentations = parseProgram(code).program.body.filter(node => node.type === "TSModuleDeclaration" && node.kind !== "namespace");
            if (!augmentations.length) return;
            let result = code;
            for (const node of augmentations.reverse()) result = result.slice(0, start(node)) + result.slice(end(node));
            return result;
          },
        },
      }, {
        name: "vite-hub-env-config-declarations",
        generateBundle(_options, bundle) {
          for (const chunk of Object.values(bundle)) {
            if (chunk.type === "chunk" && chunk.fileName.endsWith(".d.ts")) {
              chunk.code = chunk.code.replace(/^\/\/\/ <reference path="\.\.?\/host-declarations\.d\.ts" \/>\r?\n/gm, "");
            }
          }
          const chunk = bundle["index.d.ts"];
          if (chunk?.type === "chunk") chunk.code = `import "@vite-hub/env/vite";\n${chunk.code}`;
        },
      }],
      deps: {
        neverBundle: ["vite", "#vitehub/console/app", /^@vite-hub\/(?!internal(?:\/|$)|database\/runtime\/libsql-drizzle$)/],
        alwaysBundle: [/^@vite-hub\/internal/, "@vite-hub/database/runtime/libsql-drizzle"],
        onlyBundle: false,
        dts: {
          neverBundle: ["vite"],
          alwaysBundle: [/^@vite-hub\/internal/, configurationOwners],
        },
      },
      outExtensions: () => ({ dts: ".d.ts", js: ".js" }),
    },
    {
      deps: { alwaysBundle: [/./], onlyBundle: false },
      dts: false,
      entry: { "console/runtime/page-tool/page-tool": "src/page/console.ts" },
      minify: true,
      outExtensions: () => ({ js: ".js" }),
      platform: "browser",
      target: browserTarget,
      tsconfig: "tsconfig.build.json",
    },
    {
      deps: { alwaysBundle: [/./], onlyBundle: false },
      dts: false,
      entry: { "console/runtime/page-tool/content-tool": "src/page/content.ts" },
      minify: true,
      outExtensions: () => ({ js: ".js" }),
      platform: "browser",
      target: browserTarget,
      tsconfig: "tsconfig.build.json",
    },
    {
      alias: motionCoreAlias,
      deps: { alwaysBundle: [/./], onlyBundle: false },
      dts: false,
      entry: { "console/runtime/page-tool/account": "src/page/account.ts" },
      minify: true,
      outExtensions: () => ({ js: ".js" }),
      platform: "browser",
      target: browserTarget,
      tsconfig: "tsconfig.build.json",
    },
    {
      alias: motionCoreAlias,
      deps: { alwaysBundle: [/./], onlyBundle: false },
      dts: false,
      entry: { "page/pill": "src/page/pill.ts" },
      format: "iife",
      globalName: "ViteHubPagePill",
      minify: true,
      outExtensions: () => ({ js: ".js" }),
      platform: "browser",
      target: browserTarget,
      tsconfig: "tsconfig.build.json",
    },
  ],
});
