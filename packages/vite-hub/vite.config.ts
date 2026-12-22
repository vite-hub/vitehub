import { readFileSync } from "node:fs";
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

const distributionEntries = [
  ...distributionEntriesFromManifest([
    frameworkPackageManifest.exports,
    frameworkPackageManifest.bin,
  ]),
  "src/console/runtime/client/sections.ts",
].sort();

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
  "src/console/runtime/console-route.ts",
  "src/console/runtime/components/console-session-trace-layout.ts",
  "src/console/runtime/components/console-view-spec.ts",
  "src/console/runtime/client/account.ts",
  "src/console/runtime/client/account-views.ts",
  "src/console/runtime/client/appearance.ts",
  "src/console/runtime/client/chunk-recovery.ts",
  "src/console/runtime/client/comment-thread.ts",
  "src/console/runtime/client/comment-on-site.ts",
  "src/console/runtime/client/invocation.ts",
  "src/console/runtime/client/invocation-deletion.ts",
  "src/console/runtime/client/request.ts",
  "src/console/runtime/client/site-link.ts",
  "src/console/runtime/client/blob-media.ts",
  "src/console/runtime/client/content-heads.ts",
  "src/console/runtime/client/documents.ts",
  "src/console/runtime/client/format.ts",
  "src/console/runtime/client/editor.ts",
  "src/console/runtime/client/editor-paste.ts",
  "src/console/runtime/client/embed.ts",
  "src/console/runtime/client/env-groups.ts",
  "src/console/runtime/client/env-status.ts",
  "src/console/runtime/client/live.ts",
  "src/console/runtime/client/live-lazy.ts",
  "src/console/runtime/client/media.ts",
  "src/console/runtime/client/media-library.ts",
  "src/console/runtime/client/media-uploads.ts",
  "src/console/runtime/client/presence.ts",
  "src/console/runtime/client/preview.ts",
  "src/console/runtime/client/publish.ts",
  "src/console/runtime/client/mcp-adapter.ts",
  "src/console/runtime/client/mcp-client.ts",
  "src/console/runtime/client/member-access.ts",
  "src/console/runtime/client/operation-view.ts",
  "src/console/runtime/client/operations.ts",
  "src/console/runtime/client/problem.ts",
  "src/console/runtime/client/plugin-view.ts",
  "src/console/runtime/client/project.ts",
  "src/console/runtime/client/project-link.ts",
  "src/console/runtime/client/project-session.ts",
  "src/console/runtime/client/projects.ts",
  "src/console/runtime/client/publish-review.ts",
  "src/console/runtime/client/rate-limit.ts",
  "src/console/runtime/client/read-only.ts",
  "src/console/runtime/client/route-query.ts",
  "src/console/runtime/client/schedule-run.ts",
  "src/console/runtime/client/schema-form.ts",
  "src/console/runtime/client/site-access.ts",
  "src/console/runtime/client/stored.ts",
  "src/console/runtime/client/toast.ts",
  "src/console/runtime/client/workflow.ts",
  "src/console/runtime/auth-operations.ts",
  "src/console/runtime/definitions.ts",
  "src/console/runtime/mcp-client.ts",
  "src/console/runtime/primitive-icons.ts",
  "src/console/runtime/rpc.ts",
  "src/console/runtime/sections.ts",
  "src/console/runtime/skills.ts",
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
  "src/agent/console/status.get.ts",
  "src/console/runtime/server/pill.ts",
  "src/console/runtime/server/site-visitor.ts",
  "src/console/runtime/server/site.ts",
];

const configurationOwners = /^@vite-hub\/(?:agent|auth|blob|browser|channels|comments|compress|connections|database|email|i18n|kv|mcp|queue|rate-limit|realtime|sandbox|schedule|web-container|workflow|workspace)(?:\/|$)/;
const agentDeclarationRoot = `${resolve(import.meta.dirname, "../agent/dist").replaceAll("\\", "/")}/`;

function copyConsoleComponents(...files: string[]) {
  return files.map(file => ({
    from: `src/console/runtime/components/${file}`,
    to: "dist/console/runtime/components",
  }));
}

export default defineConfig({
  pack: [
    {
      ...packDefaults,
      copy: [
        { from: "../comments/dist/card.*", to: "dist/comments" },
        { from: "src/cloudflare-prerender.mjs", to: "dist" },
        { from: "../internal/src/diagnostics.ts", to: "dist", rename: "diagnostic-format.ts" },
        { from: "src/console/runtime/diagnostics.ts", to: "dist/console/runtime" },
        { from: "node_modules/is-mcp-ok/dist/console.css", to: "dist/console/runtime/components", rename: "console-mcp.css" },
        ...copyConsoleComponents(
          "console-lazy-views.ts",
          "console-wrap.ts",
          "console-app.vue",
          "console-app-page.vue",
          "console-viewer-trust.vue",
          "console-polling.ts",
          "console-new-chat.ts",
          "console-agent-list.ts",
          "console-connection-state.vue",
          "console-connection.ts",
          "console-session-bootstrap.ts",
          "console-blob.vue",
          "console-database-events.vue",
          "console-database-grid.vue",
          "console-database-model.ts",
          "console-database.vue",
          "console-definitions.vue",
          "console-comment-on-site.vue",
          "console-comment-thread.vue",
          "console-operation-detail.vue",
          "console-operation-view.vue",
          "console-plugin-component.vue",
          "console-workflow-actions.vue",
          "console-frame.vue",
          "console-home.vue",
          "console-invocation-composer.vue",
          "console-account-link.vue",
          "console-account-link-kind.vue",
          "console-account-menu.vue",
          "console-account-move.vue",
          "console-team-create.vue",
          "console-account-setup.vue",
          "console-hosted-comments-embed.vue",
          "console-account-sign-in.vue",
          "console-account-api-keys.vue",
          "console-account-env.vue",
          "console-account-settings.vue",
          "console-account-shell.vue",
          "console-account-home.vue",
          "console-welcome.vue",
          "console-account-rename.vue",
          "console-account-snippet.vue",
          "console-account-agents.vue",
          "console-member-access.vue",
          "console-account-team.vue",
          "console-account-unlink.vue",
          "console-kv.vue",
          "console-cache.vue",
          "console-site.vue",
          "console-mark.vue",
          "console-rail.vue",
          "console-project-switcher.vue",
          "console-search.vue",
          "console-search-palette.vue",
          "console-icon.vue",
          "console-dialog.vue",
          "console-menu.vue",
          "console-overlay.ts",
          "console-popover.vue",
          "console-field.vue",
          "console-input.vue",
          "console-textarea.vue",
          "console-select.vue",
          "console-switch.vue",
          "console-checkbox.vue",
          "console-radio-group.vue",
          "console-section-icon.vue",
          "console-section-toggle.vue",
          "console-session-code-preview.vue",
          "console-session-code-language.ts",
          "console-session-actions.vue",
          "console-session-cancel.vue",
          "console-session-inspector.vue",
          "invocation",
          "console-workspace-file.ts",
          "console-workspace-history.vue",
          "console-session-loading.vue",
          "console-session-navbar.vue",
          "console-agent-session.vue",
          "console-page-changes.vue",
          "console-session-copy-link.vue",
          "console-workspace-browser.vue",
          "console-session-trace-model.ts",
          "console-session-trace.vue",
          "console-session.css",
          "console-usage.vue",
          "console-usage-chart.vue",
          "console-usage-headline.vue",
          "console-usage-model-detail.vue",
          "console-usage-model.ts",
          "console-usage-share-bar.vue",
          "console-env.vue",
          "console-env-details.vue",
          "console-activity-feed.vue",
          "console-badge.vue",
          "console-kbd.vue",
          "console-avatar.vue",
          "console-alert.vue",
          "console-tabs.vue",
          "console-dashboard.ts",
          "console-dashboard-group.vue",
          "console-dashboard-panel.vue",
          "console-dashboard-toggle.vue",
          "console-dashboard-collapse.vue",
          "console-dashboard-navbar.vue",
          "console-dashboard-sidebar.vue",
          "console-command-list.vue",
          "console-auth.vue",
          "console-auth-detail.vue",
          "console-auth-action.vue",
          "console-account-team-settings.vue",
          "console-account-trash.vue",
          "console-app-settings.vue",
          "console-settings.vue",
          "console-settings-card.vue",
          "console-settings-value.vue",
        ),
        { from: "src/console/runtime/client/auth-management.ts", to: "dist/console/runtime/client" },
        { from: "src/console/runtime/client/add-primitive.ts", to: "dist/console/runtime/client" },
        { from: "src/console/runtime/client/prompts", to: "dist/console/runtime/client" },
        { from: "src/console/runtime/client/command-search.ts", to: "dist/console/runtime/client" },
        { from: "src/console/runtime/components/console-add-primitive.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/components/console-copy-prompt.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/components/console-docs-button.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/client/app-identity.ts", to: "dist/console/runtime/client" },
        { from: "src/console/runtime/client/sidebar.ts", to: "dist/console/runtime/client" },
        { from: "src/console/runtime/components/console-user-menu.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/components/console-sidebar.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/components/console-sidebar-trigger.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/components/console-sidebar-item.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/components/console-app-logo.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/components/console-app-crumb.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/client/markdown-fields.ts", to: "dist/console/runtime/client" },
        { from: "src/console/runtime/client/references.ts", to: "dist/console/runtime/client" },
        { from: "src/console/runtime/components/console-reference-field.vue", to: "dist/console/runtime/components" },
        { from: "src/console/runtime/client/highlight-languages.ts", to: "dist/console/runtime/client" },
        ...copyConsoleComponents(
          "console-auth-overview.vue",
          "console-auth-activity.vue",
          "console-auth-chart.vue",
          "console-auth-event-list.vue",
          "console-auth-event-setup.vue",
          "console-auth-user-events.vue",
          "console-state.vue",
          "console-action-button.vue",
          "console-tooltip.vue",
          "console-empty.vue",
          "console-code-text.vue",
          "console-mcp-client.vue",
          "console-mcp-connect.vue",
          "console-mcp-connection.vue",
          "console-mcp-content.vue",
          "console-skills.vue",
          "console-skill-pin.vue",
          "console-skill-tree.vue",
          "console-skill-file.vue",
          "console-loading.vue",
          "console-content-heads.vue",
          "console-documents.vue",
          "console-document-dashboard.vue",
          "console-media-library.vue",
          "console-media-selection.ts",
          "console-media-browser.vue",
          "console-media-crops.vue",
          "console-media-detail.vue",
          "console-media-field.vue",
          "console-media-focal.vue",
          "console-media-move.vue",
          "console-media-picker.vue",
          "console-media-uploads.vue",
          "console-document-settings.vue",
          "console-seo-panel.vue",
          "console-setup-hint.vue",
          "console-document-fields.vue",
          "console-document-list.vue",
          "console-document-editor.vue",
          "console-document-preview.vue",
          "console-document-diff.vue",
          "console-document-history.vue",
          "console-document-outline.vue",
          "console-document-pill.vue",
          "console-document-publish.vue",
          "console-document-singletons.vue",
          "console-document-surfaces.ts",
          "console-social-preview.vue",
          "console-schema-form.vue",
          "console-markdown-editor.vue",
          "console-comark-component.vue",
          "console-comark-props.vue",
          "console-media-dialog.vue",
          "console-property-row.vue",
          "console-page-header.vue",
          "console-presence-avatars.vue",
          "console-page-toolbar.vue",
          "console-schema-field.vue",
          "console-schema-list.vue",
          "console-schema-date-input.vue",
          "console-relative-time.vue",
          "console-value.vue",
          "console-property-list.vue",
          "console-facts.ts",
          "console-section.vue",
          "console-stat-grid.vue",
          "console-confirm.vue",
          "console-rate-limit.vue",
          "console-blob-detail.vue",
          "console-toaster.vue",
        ),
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
          name: "vite-hub-console-diagnostic-sources",
          generateBundle() {
            for (const file of ["console-client-diagnostics.ts", "error-diagnostics.ts"]) {
              const source = readFileSync(resolve(import.meta.dirname, "src", file), "utf8")
                .replaceAll("@vite-hub/internal/diagnostics", "./diagnostic-format.ts");
              this.emitFile({ type: "asset", fileName: file, source });
            }
          },
        },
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
