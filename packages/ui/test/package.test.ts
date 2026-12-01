import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js";

interface PackageManifest {
  dependencies: Record<string, string>;
  exports: Record<string, unknown>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional?: boolean }>;
}

function parsePackageManifest(source: string): PackageManifest {
  const value: unknown = JSON.parse(source);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid @vite-hub/ui package manifest.");
  }
  const dependencies = stringRecord("dependencies" in value ? value.dependencies : undefined);
  const exports = unknownRecord("exports" in value ? value.exports : undefined);
  const peerDependencies = stringRecord(
    "peerDependencies" in value ? value.peerDependencies : undefined,
  );
  const peerDependenciesMeta = optionalPeerRecord(
    "peerDependenciesMeta" in value ? value.peerDependenciesMeta : undefined,
  );
  if (!dependencies || !exports || !peerDependencies || !peerDependenciesMeta) {
    throw new TypeError("Invalid @vite-hub/ui package manifest maps.");
  }
  return { dependencies, exports, peerDependencies, peerDependenciesMeta };
}

function unknownRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return;
  return { ...value };
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  const record = unknownRecord(value);
  if (!record || Object.values(record).some((entry) => typeof entry !== "string")) return;
  return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, String(entry)]));
}

function optionalPeerRecord(value: unknown): Record<string, { optional?: boolean }> | undefined {
  const record = unknownRecord(value);
  if (!record) return;
  const entries: Array<[string, { optional?: boolean }]> = [];
  for (const [key, entry] of Object.entries(record)) {
    const metadata = unknownRecord(entry);
    if (!metadata || (metadata.optional !== undefined && typeof metadata.optional !== "boolean")) {
      return;
    }
    entries.push([key, metadata.optional === undefined ? {} : { optional: metadata.optional }]);
  }
  return Object.fromEntries(entries);
}

const packageJson = parsePackageManifest(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const stylesheet = readFileSync(new URL("../dist/styles.css", import.meta.url), "utf8");
const sourceStylesheet = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

// The root holds every component. An entry of its own is only for parts whose dependencies a chat page must not load, and
// for modules that load without the components: the theme, which apps import from nuxt.config, and the share links.
const publicEntries = [".", "./diffs", "./editor", "./file-tree", "./headless", "./highlight", "./markdown", "./markdown-editor", "./message-parts", "./motion", "./motion/core", "./nuxt", "./playground", "./theme", "./vite", "./workspace"];

describe("@vite-hub/ui package contract", () => {
  it("exposes the documented entrypoints", () => {
    expect(Object.keys(packageJson.exports).sort()).toEqual([...publicEntries, "./comment-marks.css", "./comment-send.css", "./package.json", "./styles.css", "./theme.css"].sort());
    expect(packageJson.peerDependencies).toMatchObject({
      "@iconify-json/lucide": expect.any(String),
      ai: expect.any(String),
      vite: expect.any(String),
      vue: expect.any(String),
    });
    expect(packageJson.peerDependenciesMeta).toEqual({
      // The ui-sdk editor parts' drag handle and its placement.
      "@floating-ui/dom": { optional: true },
      "@iconify-json/lucide": { optional: true },
      "@tiptap/core": { optional: true },
      "@tiptap/extension-drag-handle": { optional: true },
      "@tiptap/extension-drag-handle-vue-3": { optional: true },
      "@tiptap/extension-image": { optional: true },
      "@tiptap/extension-list": { optional: true },
      "@tiptap/extension-table": { optional: true },
      "@tiptap/pm": { optional: true },
      "@tiptap/starter-kit": { optional: true },
      "@tiptap/vue-3": { optional: true },
      vite: { optional: true },
    });
  });

  // Each fresh Node process gets its own timeout and reports the failing entrypoint.
  it.each(publicEntries)("loads JavaScript entrypoint %s from the built package", async (entry) => {
    await verifyBuiltPackageExports(new URL("../", import.meta.url), "@vite-hub/ui", [entry]);
  });

  it("ships flat console surfaces that fill their containers", () => {
    for (const block of ['[data-slot="chat"]', '[data-slot="chat-session"]', '[data-slot="agent-session"]']) {
      expect(stylesheet, block).toMatch(new RegExp(`\\n\\s*${block.replace(/[.[\]]/g, "\\$&")}\\s*\\{[^}]*height: 100%;[^}]*min-height: 0;`));
    }
    // Folded text fades to signal more content; the surrounding surfaces stay flat.
    const surfaces = stylesheet.replace(/\[data-slot="agent-session-bubble"\]\[data-folded\] \[data-slot="agent-session-bubble-text"\]\s*\{[^}]*\}/g, "");
    expect(surfaces).not.toMatch(/backdrop-filter|mask-image|linear-gradient/);
  });

  it("keeps AgentSession as a private component module", () => {
    expect(existsSync(new URL("../dist/parts/components/agent-session.js", import.meta.url))).toBe(true);
    expect(readFileSync(new URL("../dist/index.js", import.meta.url), "utf8")).toMatch(/from "\.\/(parts\/components\/agent-session|agent-session-[\w-]+)\.js"/);
  });

  it("keeps WebContainer, CodeMirror, and xterm out of the root barrel, and loads the editor and terminal on demand", () => {
    const dist = new URL("../dist/", import.meta.url);
    const read = (name: string) => readFileSync(new URL(name, dist), "utf8");
    const root = read("index.js");
    for (const name of ["@vite-hub/web-container", "@codemirror/", "@xterm/"]) expect(root, name).not.toContain(name);
    // The parts render the state of a WebContainer. Only the webContainer() runner of Workspace runs one.
    const webContainerImporters = (readdirSync(dist, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".js") && /from\s*"@vite-hub\/web-container(?:\/vue)?"/.test(read(name)));
    expect(webContainerImporters).toEqual(["parts/workspace/runners/web-container.js"]);
    expect(read("parts/workspace/workspace-editor.js")).not.toMatch(/from\s*"@codemirror\//);
    expect(read("parts/workspace/workspace-terminal.js")).not.toMatch(/from\s*"@xterm\//);
    expect(read("parts/workspace/workspace-terminal.js")).toMatch(/import\("@xterm\/xterm"\)/);
    for (const part of ["parts/workspace/runners/web-container.js", "parts/workspace/runners/render.js", "parts/workspace/workspace.js"]) {
      expect(read(part), part).not.toMatch(/from\s*"@(?:codemirror|xterm)\//);
    }
  });

  it("keeps Tiptap out of the root barrel and its own dependency", () => {
    const dist = new URL("../dist/", import.meta.url);
    expect(readFileSync(new URL("index.js", dist), "utf8")).not.toContain("@tiptap/");
    // Bundled Tiptap would be a second copy beside the one the app installs.
    expect(readFileSync(new URL("markdown-editor.js", dist), "utf8")).toMatch(/from\s*"@tiptap\/vue-3"/);
  });

  it("builds a Chat consumer without Nuxt UI or editor peers", async () => {
    const entry = "\0chat-consumer";
    await build({
      configFile: false,
      logLevel: "silent",
      build: { write: false, minify: false, rolldownOptions: { input: entry } },
      plugins: [{
        name: "chat-consumer",
        enforce: "pre",
        resolveId(id) {
          if (id === entry) return id;
          if (id === "@vite-hub/ui") return fileURLToPath(new URL("../dist/index.js", import.meta.url));
          if (/^@(?:nuxt\/ui(?:\/|$)|tiptap\/)/.test(id)) this.error(`Chat must not resolve ${id}`);
          return undefined;
        },
        load(id) {
          if (id === entry) return 'import { Chat } from "@vite-hub/ui"; document.title = Chat.name;';
          return undefined;
        },
      }],
    });
  }, 30_000);

  it("keeps KaTeX out of the global stylesheet", () => {
    expect(sourceStylesheet).not.toContain("katex");
    expect(stylesheet).not.toContain("KaTeX_Main");
  });

  it("keeps the Pierre renderer behind an on-demand chunk", () => {
    const dist = new URL("../dist/", import.meta.url);
    const sources = ["index.js", ...readdirSync(dist).filter((name) => /^code-view-[^/]+\.js$/.test(name))]
      .map((name) => readFileSync(new URL(name, dist), "utf8"));
    const rendererImport = sources
      .map((source) => source.match(/import\("\.\/(diffs\.js)"\)/)?.[1])
      .find((name): name is string => name !== undefined);

    expect(rendererImport).toBeDefined();
    expect(existsSync(new URL(rendererImport!, dist))).toBe(true);
  });
});
