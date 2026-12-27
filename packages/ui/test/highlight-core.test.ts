import { describe, expect, it, vi } from "vitest";
import { createCodeHighlight, highlightCode, plainCodeLines } from "../src/highlight-core.ts";
import { createLatestFunctions, sameContent } from "../src/internal/shallow.ts";

describe("highlightCode caching, ansi fast-path, and dedupe", () => {
  it("reuses cached lines for repeated calls and aliases, skips cache above 32 KB, and evicts LRU entries past 256", async () => {
    const first = await highlightCode("const cached = 1", "ts");
    const second = await highlightCode("const cached = 1", "typescript");
    expect(second).toBe(first);

    const large = "line\n".repeat(7_000);
    expect(large.length).toBeGreaterThan(32_768);
    const largeA = await highlightCode(large, "ansi");
    const largeB = await highlightCode(large, "ansi");
    expect(largeB).toEqual(largeA);
    expect(largeB).not.toBe(largeA);

    const hot = await highlightCode("const hot = 0", "ansi");
    const evicted = await highlightCode("const evicted = 0", "ansi");
    for (let i = 0; i < 255; i++) {
      await highlightCode(`const filler_${i} = ${i}`, "ansi");
      if (i === 128) {
        expect(await highlightCode("const hot = 0", "ansi")).toBe(hot);
      }
    }
    expect(await highlightCode("const hot = 0", "ansi")).toBe(hot);
    expect(await highlightCode("const evicted = 0", "ansi")).not.toBe(evicted);
  });

  it("highlights ansi without booting Shiki and preserves exact line/style semantics", async () => {
    vi.resetModules();
    const coreLoader = vi.fn(() => {
      throw new Error("Shiki core must not be loaded for ansi");
    });
    vi.doMock("@shikijs/core", () => ({ createHighlighterCore: coreLoader }));
    try {
      const mod = await import("../src/internal/highlight-core.ts");
      const style = { "--shiki-dark": "#e6edf3", "--shiki-light": "#1f2328" };
      expect(await mod.highlightCode("\u001b[31mfailed\u001b[0m", "ansi")).toEqual([[{ content: "failed", style }]]);
      expect(await mod.highlightCode("", "ansi")).toEqual([[]]);
      expect(await mod.highlightCode("\n\n", "ansi")).toEqual([[], []]);
      expect(await mod.highlightCode("a\r\n\r\nb\n", "ansi")).toEqual([
        [{ content: "a", style }],
        [],
        [{ content: "b", style }],
      ]);
      expect(await mod.highlightCode("\u001b]0;title\u001b\\visible\u0007", "ANSI")).toEqual([[{ content: "visible\u0007", style }]]);
      expect(coreLoader).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("@shikijs/core");
      vi.resetModules();
    }
  });

  it("deduplicates concurrent loadLanguage calls and clears failed loads for retry", async () => {
    vi.resetModules();
    const actualCore = await vi.importActual<typeof import("@shikijs/core")>("@shikijs/core");
    let loadCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.doMock("@shikijs/core", () => ({
      ...actualCore,
      createHighlighterCore: async (...args: Parameters<typeof actualCore.createHighlighterCore>) => {
        const instance = await actualCore.createHighlighterCore(...args);
        const originalLoadLanguage = instance.loadLanguage.bind(instance);
        instance.loadLanguage = async (...loadArgs) => {
          loadCalls++;
          if (loadCalls === 1) throw new Error("transient grammar load error");
          await gate;
          return originalLoadLanguage(...loadArgs);
        };
        return instance;
      },
    }));
    try {
      const mod = await import("../src/internal/highlight-core.ts");
      await expect(mod.highlightCode("a: 1", "yaml")).rejects.toThrow("transient grammar load error");
      expect(loadCalls).toBe(1);

      const p1 = mod.highlightCode("a: 1", "yaml");
      const p2 = mod.highlightCode("b: 2", "yml");
      await vi.waitFor(() => expect(loadCalls).toBe(2));
      release();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(loadCalls).toBe(2);
      expect(r1[0]!.length).toBeGreaterThan(1);
      expect(r2[0]!.length).toBeGreaterThan(1);
    } finally {
      vi.doUnmock("@shikijs/core");
      vi.resetModules();
    }
  });
});

describe("createCodeHighlight", () => {
  it("never shows an older highlight that ends after a newer one", async () => {
    const shown: unknown[] = [];
    const highlight = createCodeHighlight((lines) => shown.push(lines));

    highlight.set("const older = 1", "ts");
    highlight.set("newer", "a language Shiki does not load");
    const older = await highlightCode("const older = 1", "ts");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(older[0]!.length).toBeGreaterThan(1);
    expect(shown).toEqual([plainCodeLines("newer", "text")]);
  });

  it("shows nothing after cancel", async () => {
    const shown: unknown[] = [];
    const highlight = createCodeHighlight((lines) => shown.push(lines));

    highlight.set("const a = 1", "ts");
    highlight.cancel();
    await highlightCode("const a = 1", "ts");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(shown).toEqual([]);
  });
});

describe("options that are new objects on each render", () => {
  it("compares plain objects and arrays by content and everything else by identity", () => {
    const handler = () => {};
    expect(sameContent({ a: [1, { b: handler }] }, { a: [1, { b: handler }] })).toBe(true);
    expect(sameContent({ a: [1, { b: handler }] }, { a: [1, { b: () => {} }] })).toBe(false);
    expect(sameContent({ a: undefined }, { b: undefined })).toBe(false);
    expect(sameContent(new Map(), new Map())).toBe(false);
  });

  it("keeps one function per place that calls the newest one, at any depth", () => {
    const withLatest = createLatestFunctions();
    const optionsOf = (turn: number) => ({ menu: { items: [{ onOpen: () => `open ${turn}` }] }, onSelect: () => `select ${turn}` });
    const first = withLatest(optionsOf(1));
    const second = withLatest(optionsOf(2));

    expect(sameContent(first, second)).toBe(true);
    expect(first.onSelect()).toBe("select 2");
    expect(first.menu.items[0]!.onOpen()).toBe("open 2");
    expect(sameContent(second, withLatest({ ...optionsOf(3), onSelect: undefined }))).toBe(false);
  });
});
