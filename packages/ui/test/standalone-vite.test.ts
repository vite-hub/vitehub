import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { createApp } from "vue";

import { useViteHubUIIcons } from "../src/config.ts";
import { standaloneUI } from "../src/standalone/vite.ts";

const stylesheet = resolve(import.meta.dirname, "../styles.css");
const relativeTimeEntry = resolve(import.meta.dirname, "../registry/relative-time/index.ts");
const standaloneRelativeTime = resolve(import.meta.dirname, "../src/standalone/relative-time.ts").replaceAll("\\", "/");

type ResolveId = { handler(id: string, importer?: string): unknown };
type Transform = { handler(code: string, id: string): unknown };

function transform(id: string): string {
  const hook = standaloneUI().transform as Transform;
  const result = hook.handler(readFileSync(stylesheet, "utf8"), id);
  if (typeof result !== "string") throw new TypeError(`The stylesheet was not transformed for ${id}.`);
  return result;
}

describe("standaloneUI()", () => {
  it("ships the dropdown and both thread action icons", () => {
    const load = standaloneUI().load as { handler(id: string): string };
    const parts = load.handler("\0vitehub-ui-standalone-components");
    expect(parts).toMatch(/export \{[^}]*ViteHubDropdownMenu[^}]*\} from .*parts\.ts/);
    const icons = load.handler("\0virtual:vitehub-ui-icons");
    expect(icons).toContain('"i-lucide-ellipsis"');
    expect(icons).toContain('"i-lucide-link"');
  });

  it("draws every default icon, such as the MingCute attach and send of the comment composer", () => {
    const load = standaloneUI().load as { handler(id: string): string };
    const drawn = Object.keys(JSON.parse(load.handler("\0virtual:vitehub-ui-icons").replace(/^export const icons = |;$/g, "")));
    const defaults = createApp({}).runWithContext(() => Object.values(useViteHubUIIcons().value).filter(Boolean));
    expect(defaults).toContain("i-mingcute-arrow-up-line");
    expect(defaults.filter(name => !drawn.includes(name))).toEqual([]);
  });

  it.each(["", "?inline"])("drops the Chat and terminal styles from the stylesheet imported as %j", (query) => {
    const css = transform(`${stylesheet}${query}`);
    expect(css).not.toContain("comark-ui/chat/style.css");
    expect(css).not.toContain("@xterm/xterm/css/xterm.css");
    expect(css).toContain("@import \"./registry/comments/comments.css\";");
  });

  it("replaces RelativeTime.vue with the standalone stand-in so standalone builds stay free of lazy tooltip chunks", () => {
    const resolveId = standaloneUI().resolveId as ResolveId;
    expect(resolveId.handler("./RelativeTime.vue", relativeTimeEntry)).toBe(standaloneRelativeTime);
  });
});
