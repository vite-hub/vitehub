/**
 * The rules of the small parts of a workspace that need no framework: whether an example can run on the machine of
 * the reader and with which command, the language name of a file, the cursor type, and the browser that cannot run a
 * WebContainer. `readManager()` reads `localStorage`; the other functions are pure. This module renders nothing.
 */
import type { WorkspaceExample } from "./workspace-core.ts";

export const managers = ["pnpm", "npm", "yarn", "bun"] as const;
export type PackageManager = typeof managers[number];

export const storageKey = "vitehub:workspace:pm";

export const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** Whether the example declares a local development command. */
export function canRunLocally(files: WorkspaceExample["files"]): boolean {
  const text = files?.["package.json"];
  if (!text) return false;
  try {
    const manifest: unknown = JSON.parse(text);
    if (!manifest || typeof manifest !== "object" || !("scripts" in manifest)) return false;
    const { scripts } = manifest;
    return !!scripts && typeof scripts === "object" && "dev" in scripts && typeof scripts.dev === "string" && !!scripts.dev.trim();
  } catch {
    return false;
  }
}

/** A safe folder name for the new project. */
export function localDirectory(id: string): string {
  return id.toLowerCase().replace(/[^a-z\d]+/g, "-").replace(/^-|-$/g, "") || "vitehub-app";
}

/** The command that creates the project in a folder from `source`, a URL or a path. */
export function localCommand(manager: PackageManager, dir: string, source: string): string {
  if (manager === "pnpm") return `pnpm create vitehub@latest ${dir} --from ${source}`;
  if (manager === "npm") return `npm create vitehub@latest ${dir} -- --from ${source}`;
  return `${manager} create vitehub ${dir} --from ${source}`;
}

export function readManager(): PackageManager {
  try {
    const stored = localStorage.getItem(storageKey);
    return managers.find(manager => manager === stored) ?? "pnpm";
  } catch {
    return "pnpm";
  }
}

/** The cursor position that `WorkspaceEditor` emits with `cursor`. Both numbers start at 1. */
export interface WorkspaceCursor {
  line: number;
  column: number;
}

export const languages: Record<string, string> = {
  astro: "Astro",
  cjs: "JavaScript",
  css: "CSS",
  html: "HTML",
  js: "JavaScript",
  json: "JSON",
  jsonc: "JSON with Comments",
  jsonl: "JSON Lines",
  jsx: "JavaScript JSX",
  md: "Markdown",
  mdx: "MDX",
  mjs: "JavaScript",
  mts: "TypeScript",
  svelte: "Svelte",
  ts: "TypeScript",
  tsx: "TypeScript JSX",
  vue: "Vue",
};

/** The name of the language of `path`, as VS Code shows it, such as `TypeScript` for `app.ts`. */
export function workspaceLanguage(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const type = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return (Object.hasOwn(languages, type) ? languages[type] : undefined) ?? "Plain Text";
}

export type UnsupportedBrowser = "safari" | "unknown";

/** Safari, including every browser on iOS, which all use WebKit. */
export function detectUnsupportedBrowser(userAgent: string): UnsupportedBrowser {
  const webkitOnly = /Safari\//.test(userAgent) && !/(Chrome|Chromium|Edg|OPR|Firefox)\//.test(userAgent);
  const ios = /(iPhone|iPad|iPod)/.test(userAgent);
  return webkitOnly || ios ? "safari" : "unknown";
}

