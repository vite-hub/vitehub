import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { Validator } from "@cfworker/json-schema";
import type { Schema } from "@cfworker/json-schema";
import { describe, expect, it } from "vitest";

import { buildRegistry, dependenciesOf, importsOf, ports, registryItems, tokensToCssVars } from "../registry/registry.ts";
import type { RegistryItem, RegistrySource } from "../registry/registry.ts";

const ui = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ui), "utf8");
const list = (directory: string) => {
  const url = new URL(directory, ui);
  return existsSync(url) ? readdirSync(url, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name) : [];
};
const source: RegistrySource = { list, read };
const schema = (name: string): Schema => JSON.parse(read(`registry/schema/${name}`));

const built = buildRegistry(source);
const items: RegistryItem[] = Object.entries(built)
  .filter(([name]) => name !== "registry.json")
  .map(([, content]) => JSON.parse(content));
const index: { items: RegistryItem[] } = JSON.parse(built["registry.json"] ?? "");
const item = (name: string) => items.find((entry) => entry.name === name);
const { dependencies: pins }: { dependencies: Record<string, string> } = JSON.parse(read("package.json"));

describe("@vitehub registry", () => {
  it("validates every item against the shadcn-vue item schema", () => {
    const validator = new Validator(schema("registry-item.json"), "7", false);
    for (const entry of items) {
      const result = validator.validate(entry);
      expect(result.errors, entry.name).toEqual([]);
    }
  });

  it("validates the index against the shadcn-vue registry schema", () => {
    const validator = new Validator(schema("registry.json"), "7", false);
    validator.addSchema(schema("registry-item.json"), "https://ui.shadcn.com/schema/registry-item.json");
    expect(validator.validate(index).errors).toEqual([]);
  });

  it("keeps file content out of the index and in each item", () => {
    for (const entry of index.items) for (const file of entry.files ?? []) expect(file, entry.name).not.toHaveProperty("content");
    for (const entry of items) for (const file of entry.files ?? []) expect(file.content, `${entry.name} ${file.path}`).toEqual(expect.any(String));
  });

  it("references only @vitehub items, and never Reka UI", () => {
    for (const entry of items) {
      for (const dependency of entry.registryDependencies ?? []) expect(dependency, entry.name).toMatch(/^@vitehub\/[\w-]+$/);
      const packages = [entry.dependencies, entry.devDependencies].flat().filter((name) => typeof name === "string");
      expect(packages, entry.name).not.toContainEqual(expect.stringMatching(/^reka-ui(?:@|$)/));
      for (const file of entry.files ?? []) expect(file.content, `${entry.name} ${file.path}`).not.toMatch(/["']reka-ui["']/);
    }
  });

  it("installs each component file under components/vitehub/<item>/", () => {
    for (const entry of items.filter((candidate) => candidate.type !== "registry:item")) {
      for (const file of entry.files ?? []) {
        expect(file.path).toMatch(new RegExp(`^components/vitehub/${entry.name}/[\\w.-]+$`));
        expect(file).not.toHaveProperty("target");
      }
    }
  });

  it("has an installable example for every component and block in the docs selector", () => {
    for (const { name, type } of items) {
      if (name.startsWith("example-") || (type !== "registry:component" && type !== "registry:block")) continue;
      expect(item(`example-${name}`)?.registryDependencies, name).toContain(`@vitehub/${name}`);
    }
  });

  it("derives the item and package dependencies from the imports", () => {
    expect(item("status")?.registryDependencies).toEqual(["@vitehub/core"]);
    expect(item("copy-button")?.registryDependencies).toEqual(["@vitehub/core", "@vitehub/motion"]);
    expect(item("copy-button")?.dependencies).toEqual(["@lucide/vue", `@ui-sdk/vue@${pins["@ui-sdk/vue"]}`]);
    expect(item("core")?.dependencies).toEqual(["tw-animate-css", `@ui-sdk/core@${pins["@ui-sdk/core"]}`]);
    expect(item("example-status")?.registryDependencies).toEqual(["@vitehub/status"]);
    expect(item("example-copy-button")?.registryDependencies).toEqual(["@vitehub/copy-button"]);
    expect(item("base")?.registryDependencies).toEqual(["@vitehub/theme", "@vitehub/core"]);
    const ui = "@vite-hub/ui@>=0.19.1 <1.0.0";
    expect(item("motion")?.dependencies).toBeUndefined();
    expect(item("avatar-stack")?.registryDependencies).toEqual(["@vitehub/core", "@vitehub/motion"]);
    expect(item("code-block")?.registryDependencies).toEqual(["@vitehub/copy-button", "@vitehub/core"]);
    expect(item("code-block")?.dependencies).toBeUndefined();
    expect(item("code-view")?.dependencies).toEqual([ui]);
    expect(item("file-tree")?.dependencies).toEqual([ui]);
    expect(item("example-code-block")?.dependencies).toEqual([ui]);
    expect(item("comments")?.registryDependencies).toEqual(["@vitehub/avatar-stack", "@vitehub/core", "@vitehub/motion", "@vitehub/relative-time"]);
    expect(item("comments")?.dependencies).toEqual(["@lucide/vue", "@vite-hub/comments", ui]);
    expect(item("example-comments")?.dependencies).toContain(ui);
    expect(dependenciesOf("mixed", ['import "@vite-hub/ui/motion"; import("@vite-hub/ui/diffs");'], {}).packages).toEqual([ui]);
    expect(item("markdown")?.registryDependencies).toEqual(["@vitehub/code-block", "@vitehub/core"]);
    expect(item("markdown")?.dependencies).toEqual(["@lucide/vue", `@ui-sdk/vue@${pins["@ui-sdk/vue"]}`, ui]);
    expect(item("markdown-editor")?.registryDependencies).toEqual(["@vitehub/button", "@vitehub/core", "@vitehub/markdown"]);
    expect(item("markdown-editor")?.dependencies).toEqual(expect.arrayContaining(["@tiptap/vue-3", "@floating-ui/dom", ui]));
    expect(item("trace")?.registryDependencies).toEqual(["@vitehub/core"]);
    expect(item("trace")?.dependencies).toEqual(["@lucide/vue", `@ui-sdk/vue@${pins["@ui-sdk/vue"]}`]);
    expect(item("trace-run")?.registryDependencies).toEqual(["@vitehub/code-block", "@vitehub/core", "@vitehub/trace"]);
    expect(item("trace-run")?.dependencies).toEqual(["@lucide/vue"]);
    expect(item("agent-session")?.registryDependencies).toEqual(["@vitehub/core", "@vitehub/markdown", "@vitehub/workbench"]);
    expect(item("agent-session")?.dependencies).toEqual(["@lucide/vue"]);
    expect(item("document-header")?.registryDependencies).toEqual(["@vitehub/core"]);
    expect(item("document-editor")?.registryDependencies).toEqual(["@vitehub/core", "@vitehub/document-header"]);
    expect(item("workbench")?.registryDependencies).toEqual(["@vitehub/core", "@vitehub/dropdown-menu"]);
    expect(item("pull-request-view")?.registryDependencies).toEqual(["@vitehub/avatar", "@vitehub/avatar-stack", "@vitehub/badge", "@vitehub/button", "@vitehub/core", "@vitehub/relative-time", "@vitehub/skeleton", "@vitehub/textarea"]);
    expect(item("ticket-view")?.registryDependencies).toEqual(["@vitehub/avatar", "@vitehub/avatar-stack", "@vitehub/core", "@vitehub/skeleton"]);
    expect(item("line-chart")?.registryDependencies).toEqual(["@vitehub/core"]);
    expect(item("activity-timeline")?.registryDependencies).toEqual(["@vitehub/core", "@vitehub/empty", "@vitehub/relative-time", "@vitehub/skeleton"]);
  });

  it("reads import statements and CSS imports, and pins ui-sdk to the npm package's release", () => {
    expect(importsOf(`<script setup lang="ts">
import "../core/vitehub.css";
import type { A } from "./types.ts";
import { Button } from "@ui-sdk/vue/button";
import { ref } from "vue";
</script>`)).toEqual(["../core/vitehub.css", "./types.ts", "@ui-sdk/vue/button", "vue"]);
    expect(importsOf(`@import "@ui-sdk/core/web.css";\n@import url("./local.css");`)).toEqual(["@ui-sdk/core/web.css", "./local.css"]);
    expect(importsOf('const diffs = () => import("@vite-hub/ui/diffs");')).toEqual(["@vite-hub/ui/diffs"]);
    expect(importsOf('export { a } from "../../src/a.ts";\nexport type * from "./types.ts";')).toEqual(["../../src/a.ts", "./types.ts"]);
    expect(dependenciesOf("a", ['import { B } from "../b/index.ts";\nimport x from "pkg/sub";\nimport "@scope/pkg/file.css";'], {})).toEqual({
      packages: ["@scope/pkg", "pkg"],
      registry: ["@vitehub/b"],
    });
    expect(dependenciesOf("a", ['import { Button } from "@ui-sdk/vue/button";'], { "@ui-sdk/vue": "1.2.3-beta.4" }).packages).toEqual(["@ui-sdk/vue@1.2.3-beta.4"]);
    expect(() => dependenciesOf("a", ['import { Button } from "@ui-sdk/vue/button";'], { "@ui-sdk/vue": "^1.2.3" })).toThrow("does not pin");
    expect(() => dependenciesOf("a", ['import x from "../../src/index.ts";'], {})).toThrow('Import another item as "../<name>".');
  });

  it("writes one file for each item and the index", () => {
    expect(Object.keys(built).sort()).toEqual(["registry.json", ...index.items.map((entry) => `${entry.name}.json`)].sort());
    expect(buildRegistry(source)).toEqual(built);
  });

  it.each(["vue", "react", "svelte"] as const)("installs motion and the items on it without @vite-hub/ui in %s", (framework) => {
    const { items: ported } = registryItems(source, framework);
    const find = (name: string) => ported.find((entry) => entry.name === name);
    const installed = (name: string, seen = new Set<string>()): Set<string> => {
      if (seen.has(name)) return seen;
      seen.add(name);
      for (const dependency of find(name)?.registryDependencies ?? []) installed(dependency.replace("@vitehub/", ""), seen);
      return seen;
    };
    for (const name of ["motion", "copy-button", "progress", "drop-field", "hold-to-delete", "inline-edit", "avatar-stack"]) {
      const files = [...installed(name)].flatMap((entry) => find(entry)?.files ?? []);
      const paths = new Set(files.map((file) => file.path.replace(/\.tsx?$/, "")));
      expect([...installed(name)].flatMap((entry) => find(entry)?.dependencies ?? []).filter((dependency) => dependency.startsWith("@vite-hub/")), name).toEqual([]);
      for (const file of files) {
        for (const specifier of importsOf(file.content ?? "").filter((value) => value.startsWith("."))) {
          expect(paths, `${file.path} imports ${specifier}`).toContain(posix.join(posix.dirname(file.path), specifier).replace(/\.tsx?$/, ""));
        }
      }
    }
    const roll = find("motion")?.files?.find((file) => /\/(?:RollNumber|roll-number)\./.test(file.path))?.content ?? "";
    expect(roll).toMatch(/import\("\.\/number(?:\.ts)?"\)\.then/);
    expect(roll).not.toMatch(/from "\.\/number/);
  });

  it("uses the installed core announcer in HoldToDelete", () => {
    const hold = item("hold-to-delete");
    const engine = hold?.files?.find((file) => file.path.endsWith("/hold-to-delete.ts"));
    expect(hold?.registryDependencies).toContain("@vitehub/core");
    expect(importsOf(engine?.content ?? "")).toContain("../core/announce.ts");
    expect(item("core")?.files).toContainEqual(expect.objectContaining({ path: "components/vitehub/core/announce.ts" }));
  });

  it("puts fonts in theme and keeps light and dark tokens separate", () => {
    const css = `:root {
  --font-sans: sans-serif;
  --font-mono: monospace;
  --background: white;
}
:is(.dark, [data-theme="dark"]) {
  --background: black;
}`;
    expect(tokensToCssVars(css)).toEqual({
      theme: { "font-sans": "sans-serif", "font-mono": "monospace" },
      light: { background: "white" },
      dark: { background: "black" },
    });
    expect(item("theme")?.cssVars).toEqual(tokensToCssVars(read("../kit/src/styles/tokens.css")));
  });

  it("rejects an invalid registry item before reading its files", () => {
    expect(() => buildRegistry({
      list: () => [],
      read: (path) => {
        expect(path).toBe("registry/registry.json");
        return JSON.stringify({ name: "vitehub", homepage: "https://vitehub.dev", items: [{ name: "invalid", type: "registry:file", files: [{ type: "registry:file" }] }] });
      },
    })).toThrow("registry/registry.json does not match the shadcn-vue registry schema.");
  });

  it("gives the app's components layer a rule, so a hoisted empty layer statement cannot move it before base", () => {
    expect(item("core")?.css).toEqual({ "@layer components": { ":where([data-slot])": { "box-sizing": "border-box" } } });
  });

  it("starts each item stylesheet with the layer order, so a sheet that loads before the core stylesheet cannot put components before base", () => {
    const order = "@layer theme, base, comark, components, utilities;";
    expect(read("registry/core/vitehub.css")).toContain(`\n${order}\n`);
    const sheets = [...items, ...ports.flatMap((port) => registryItems(source, port).items)].flatMap((entry) => entry.files ?? []).filter((file) => file.path.endsWith(".css") && file.content?.includes("@layer components"));
    expect(sheets.length).toBeGreaterThan(70);
    for (const sheet of sheets) expect(sheet.content?.startsWith(`${order}\n`), sheet.path).toBe(true);
  });

  it("loads the core stylesheet before an item stylesheet, so the item's layer cannot come before base", () => {
    const late = items.filter((entry) => entry.name !== "motion").flatMap((entry) => (entry.files ?? []).filter((file) => file.path.endsWith(".vue")).flatMap((file) => {
      const imports = importsOf(file.content ?? "").filter((specifier) => specifier.endsWith(".css"));
      const own = imports.findIndex((specifier) => specifier.startsWith("./") && entry.files?.some((sheet) => sheet.path.endsWith(specifier.slice(1)) && sheet.content?.includes("@layer")));
      return own !== -1 && !imports.slice(0, own).includes("../core/vitehub.css") ? [file.path] : [];
    }));
    expect(late).toEqual([]);
  });

  it("inlines every item stylesheet that styles.css imports, and the core stylesheet is not one of them", () => {
    const imports = [...read("styles.css").matchAll(/^@import "\.\/registry\/([\w-]+)\/[\w-]+\.css";$/gm)].map(([, name]) => name);
    expect(imports).toEqual(["status", "copy-button", "message", "bubble", "attachment", "prompt-input", "motion", "sync-status", "connection-status", "progress", "drop-field", "hold-to-delete", "inline-edit", "avatar-stack", "marker", "tooltip", "relative-time", "sidebar", "empty", "filter-search", "device-frame", "browser-frame", "code-block", "code-view", "review-diff", "file-tree", "markdown", "markdown-editor", "editor-preview", "comments", "chat", "message-parts", "chat-message", "chat-session", "tool-list", "trace", "trace-run", "agent-session", "document-header", "document-editor", "workbench", "avatar", "badge", "skeleton", "pull-request-view", "ticket-view", "activity-timeline", "line-chart"]);
  });
});

describe.each(["vue", ...ports] as const)("@vite-hub/ui range in the %s registry", (framework) => {
  const output = Object.entries(buildRegistry(source, framework)).filter(([name]) => !name.endsWith("registry.json"));
  const rangesOf = (content: string) => ((JSON.parse(content) as RegistryItem).dependencies ?? []).filter((dependency) => dependency.startsWith("@vite-hub/ui"));

  it("is the same in every item, because a CLI keeps just one range when it installs several items in any order", () => {
    expect([...new Set(output.flatMap(([, content]) => rangesOf(content)))]).toEqual(["@vite-hub/ui@>=0.19.1 <1.0.0"]);
  });

  it("is on the comments item, which needs the mention helpers of 0.19.1", () => {
    const comments = output.find(([name]) => name.endsWith("/comments.json") || name === "comments.json");
    expect(rangesOf(comments?.[1] ?? "{}")).toEqual(["@vite-hub/ui@>=0.19.1 <1.0.0"]);
  });
});

describe.each(ports)("@vitehub registry for %s", (port) => {
  const output = buildRegistry(source, port);
  const ported = registryItems(source, port).items;
  const built = (name: string): Record<string, unknown> => JSON.parse(output[`${port}/${name}.json`] ?? "null");

  it("validates every item against the schema of its CLI", () => {
    const validator = port === "react" ? new Validator(schema("registry-item.json"), "7", false) : new Validator(schema("shadcn-svelte-registry-item.json"), "2020-12", false);
    for (const entry of ported) expect(validator.validate(built(entry.name)), entry.name).toMatchObject({ valid: true });
  });

  it("ships the port folder and the files shared with Vue, flat, with no Vue file or Vue import", () => {
    const button = ported.find((entry) => entry.name === "button");
    const paths = button?.files?.map((file) => file.path) ?? [];
    expect(paths).toEqual(expect.arrayContaining(["components/vitehub/button/button.css", "components/vitehub/button/types.ts", "components/vitehub/button/index.ts", "components/vitehub/button/link.ts"]));
    for (const entry of ported) {
      const specifiers = entry.files?.flatMap((file) => importsOf(file.content ?? "")) ?? [];
      if (port === "react") expect(specifiers.filter((specifier) => /^\..*\.tsx?$/.test(specifier)), entry.name).toEqual([]);
      expect((entry.files ?? []).filter((file) => file.path.endsWith(".vue")), entry.name).toEqual([]);
      expect(specifiers.filter((specifier) => (specifier.startsWith(".") && specifier.includes(`/${port}/`)) || /(?:^|[/@])vue(?:$|[/-])|\.vue$/.test(specifier)), entry.name).toEqual([]);
    }
    expect(button?.dependencies).toContain(`@ui-sdk/${port}@${pins["@ui-sdk/vue"]}`);
    expect(button?.registryDependencies).toEqual(["@vitehub/core"]);
  });

  it("writes the items below the port folder, in the format of its CLI", () => {
    expect(Object.keys(output).every((name) => name.startsWith(`${port}/`))).toBe(true);
    expect(built("registry").items).toHaveLength(ported.length);
    expect(built("button").$schema).toMatch(port === "react" ? "ui.shadcn.com" : "shadcn-svelte.com");
    expect(built("button").registryDependencies).toEqual([port === "react" ? "@vitehub/core" : "./core.json"]);
    expect(built("button").files).toContainEqual(expect.objectContaining(port === "react" ? { path: "components/vitehub/button/index.ts" } : { target: "vitehub/button/index.ts" }));
    expect(built("theme").devDependencies).toEqual(port === "react" ? undefined : ["shadcn-svelte"]);
    expect(built("base").config).toEqual(port === "react" ? { iconLibrary: "lucide", registries: { "@vitehub": "https://vitehub.dev/r/react/{name}.json" } } : { iconLibrary: "lucide" });
  });

  it("requires the comark-ui release with shared styles and includes its peers", () => {
    const { peerDependencies: peers }: { peerDependencies: Record<string, string> } = JSON.parse(read("node_modules/comark-ui/package.json"));
    const required = ["comark-ui@^0.19.4", `comark@${peers.comark}`, `markshape@${peers.markshape}`];
    const comarkOf = (entry: RegistryItem) => (entry.dependencies ?? []).filter((dependency) => /^(?:@?comark|markshape)/.test(dependency)).sort();
    const found = Object.fromEntries(ported.map((entry) => [entry.name, comarkOf(entry)]).filter(([, dependencies]) => dependencies?.length));
    expect(found).toEqual({
      markdown: [...required, `@comark/${port}@${peers.comark}`].sort(),
      "markdown-editor": [...required].sort(),
      "message-parts": [...required].sort(),
    });
  });

  it("has the example of each ported item that has one in Vue, so the parity check covers the item", () => {
    const missing = ported.map((entry) => `example-${entry.name}`).filter((name) => item(name) && !ported.some((entry) => entry.name === name));
    expect(missing).toEqual([]);
  });

  it("ships the highlighter with code-block instead of @vite-hub/ui", () => {
    const block = ported.find((entry) => entry.name === "code-block");
    const engine = block?.files?.filter((file) => file.path.endsWith("/highlight-core.ts")) ?? [];
    expect(engine.map((file) => file.content)).toEqual([read("src/internal/highlight-core.ts")]);
    expect(block?.dependencies).toEqual([`@shikijs/core@${pins["@shikijs/core"]}`, `shiki@${pins.shiki}`]);
    const importers = block?.files?.filter((file) => importsOf(file.content ?? "").includes(port === "react" ? "./highlight-core" : "./highlight-core.ts")).map((file) => file.path.split("/").at(-1));
    expect(importers).toEqual(port === "react" ? ["highlighted-code.tsx"] : ["CodeBlockLine.svelte", "highlighted-code.svelte.ts"]);
  });

  it("ships the comment layer and example", () => {
    expect(ported.find(entry => entry.name === "comments")?.files?.map(file => file.path)).toContain(`components/vitehub/comments/${port === "react" ? "layer.tsx" : "CommentLayer.svelte"}`);
    expect(built("example-comments").registryDependencies).toContain(port === "react" ? "@vitehub/comments" : "./comments.json");
  });

  it("stops when a shipped file imports a file that is for Vue only", () => {
    const broken: RegistrySource = { list, read: (path) => (path.endsWith(`/button/${port}/index.ts`) ? `export { default } from "../Button.vue";\n` : read(path)) };
    expect(() => buildRegistry(broken, port)).toThrow(`The ${port} item "button" ships "registry/button/${port}/index.ts", which imports "../Button.vue". That file is for Vue only.`);
  });

  it("stops when an item needs an item that has no port", () => {
    const broken: RegistrySource = {
      list: (directory) => (directory === `registry/status/${port}/` ? [] : list(directory)),
      read: (path) => (path.endsWith(`/button/${port}/index.ts`) ? `export * from "../../status/index.ts";\n` : read(path)),
    };
    expect(() => buildRegistry(broken, port)).toThrow(`The ${port} item "button" needs @vitehub/status, which has no ${port} port. Add registry/status/${port}/.`);
  });
});
