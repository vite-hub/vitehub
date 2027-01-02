// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgress } from "../src/motion/create-progress.ts";
import { forceReducedMotion } from "../src/motion/reduced-motion.ts";

describe("createProgress", () => {
  afterEach(() => {
    forceReducedMotion(undefined);
    vi.restoreAllMocks();
  });

  it("avoids per-frame clientWidth reads and updates geometry cleanly on mid-wave resize", () => {
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    let now = 0;
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    const origRO = globalThis.ResizeObserver;

    let onResize: ResizeObserverCallback | undefined;
    let currentWidth = 400;
    let clientWidthReads = 0;

    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextId++;
      rafQueue.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      rafQueue.delete(id);
    };
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) { onResize = cb; }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    const stepFrames = (count: number) => {
      for (let i = 0; i < count; i++) {
        now += 16;
        const batch = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, cb] of batch) cb(now);
      }
    };

    const host = document.createElement("div");
    document.body.append(host);
    const origCreateNS = document.createElementNS.bind(document);
    const createSpy = vi.spyOn(document, "createElementNS").mockImplementation((ns: string | null, tag: string) => {
      const el = origCreateNS(ns, tag);
      if (tag === "svg") {
        Object.defineProperty(el, "clientWidth", {
          configurable: true,
          get() {
            clientWidthReads++;
            return currentWidth;
          },
        });
      }
      return el;
    });

    try {
      const progress = createProgress(host, { label: "Uploading" });
      createSpy.mockRestore();

      const chart = host.querySelector<SVGSVGElement>('[data-part="bar"]')!;
      const rail = host.querySelector<SVGPathElement>('[data-part="rail"]')!;
      const fill = host.querySelector<SVGPathElement>('[data-part="fill"]')!;

      expect(chart.getAttribute("viewBox")).toBe("0 0 400 8");
      const initialRail = rail.getAttribute("d")!;
      expect(initialRail).toBe("M2.00 3.00L398.00 3.00A1.00 1.00 0 0 1 398.00 5.00L2.00 5.00A1.00 1.00 0 0 1 2.00 3.00Z");

      progress.set(null);
      expect(progress.phase).toBe("wave");
      const readsAfterStart = clientWidthReads;

      stepFrames(20);
      expect(clientWidthReads).toBe(readsAfterStart);
      const fillBeforeResize = fill.getAttribute("d")!;
      expect(fillBeforeResize.length).toBeGreaterThan(0);

      currentWidth = 900;
      onResize?.([{ contentRect: { width: 900 } } as ResizeObserverEntry], {} as ResizeObserver);
      expect(chart.getAttribute("viewBox")).toBe("0 0 900 8");
      expect(rail.getAttribute("d")).toBe("M2.00 3.00L898.00 3.00A1.00 1.00 0 0 1 898.00 5.00L2.00 5.00A1.00 1.00 0 0 1 2.00 3.00Z");
      expect(fill.getAttribute("d")).toContain("898.00");

      currentWidth = 0;
      onResize?.([{ contentRect: { width: 0 } } as ResizeObserverEntry], {} as ResizeObserver);
      expect(chart.getAttribute("viewBox")).toBe("0 0 900 8");

      stepFrames(10);
      progress.destroy();
      stepFrames(1);
    } finally {
      host.remove();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      globalThis.ResizeObserver = origRO;
    }
  });

  it("emits flat 2-endpoint fill paths under reduced motion", () => {
    forceReducedMotion(true);
    const host = document.createElement("div");
    document.body.append(host);
    const origCreateNS = document.createElementNS.bind(document);
    vi.spyOn(document, "createElementNS").mockImplementation((ns: string | null, tag: string) => {
      const el = origCreateNS(ns, tag);
      if (tag === "svg") Object.defineProperty(el, "clientWidth", { configurable: true, get: () => 204 });
      return el;
    });
    const progress = createProgress(host);
    const fill = host.querySelector<SVGPathElement>('[data-part="fill"]')!;
    progress.set(0.5);
    expect(fill.getAttribute("d")).toBe("M2.00 2.00L102.00 2.00A2.00 2.00 0 0 1 102.00 6.00L2.00 6.00A2.00 2.00 0 0 1 2.00 2.00Z");
    progress.reset();
    expect(fill.getAttribute("d")).toBe("");
    progress.destroy();
    host.remove();
  });
});
