import { describe, expect, it, vi } from "vitest";
import { createCodeHighlight, highlightCode, plainCodeLines } from "../src/highlight-core.ts";
import { createLatestFunctions, sameContent } from "../src/internal/shallow.ts";

describe("highlightCode caching, ansi fast-path, and dedupe", () => {
  it("isolates cached lines, tokens and styles across aliases", async () => {
    const first = await highlightCode("const cached = 1", "ts");
    const expected = structuredClone(first);
    first[0]![0]!.content = "changed";
    first[0]![0]!.style!["--shiki-dark"] = "changed";
    first.pop();
    const second = await highlightCode("const cached = 1", "typescript");
    expect(second).toEqual(expected);
    second.pop();
    expect(await highlightCode("const cached = 1", "ts")).toEqual(expected);
  });

  it("skips large inputs and evicts the least recently used entry past 256", async () => {
    vi.resetModules();
    const codeToTokens = vi.fn(() => ({ tokens: [] }));
    vi.doMock("@shikijs/core", () => ({
      createHighlighterCore: () => ({ getLoadedLanguages: () => ["typescript"], codeToTokens }),
    }));
    try {
      const mod = await import("../src/internal/highlight-core.ts");
      const large = "x".repeat(32_769);
      await mod.highlightCode(large, "ts");
      await mod.highlightCode(large, "ts");
      await mod.highlightCode("hot", "ts");
      await mod.highlightCode("evicted", "ts");
      for (let i = 0; i < 255; i++) {
        await mod.highlightCode(String(i), "ansi");
        if (i === 128) await mod.highlightCode("hot", "typescript");
      }
      await mod.highlightCode("hot", "ts");
      expect(codeToTokens).toHaveBeenCalledTimes(4);
      await mod.highlightCode("evicted", "ts");
      expect(codeToTokens).toHaveBeenCalledTimes(5);
    } finally {
      vi.doUnmock("@shikijs/core");
      vi.resetModules();
    }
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

describe("highlightCode on a stalled machine", () => {
  it("highlights again when the clock jumped past the line time limit", async () => {
    const code = "const answer = compute(1, 2)";
    vi.resetModules();
    const expected = await (await import("../src/internal/highlight-core.ts")).highlightCode(code, "ts");
    vi.resetModules();
    const mod = await import("../src/internal/highlight-core.ts");
    await mod.highlightCode("warm", "ts");
    let stalledReads = 6;
    let offset = 0;
    const now = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => {
      if (stalledReads-- > 0) offset += 600;
      return now() + offset;
    });
    try {
      expect(expected[0]!.length).toBeGreaterThan(5);
      expect(await mod.highlightCode(code, "ts")).toEqual(expected);
      expect(stalledReads).toBeLessThan(0);
    } finally {
      clock.mockRestore();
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
