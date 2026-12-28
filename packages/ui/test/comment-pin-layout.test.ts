import type { AnchorPosition, CommentThread, ResolvedAnchor } from "@vite-hub/comments/client";
import { describe, expect, it } from "vitest";
import { commentPinSpacing, resolveCommentPinSpots } from "../src/internal/comment-pin-layout.ts";

type PinThread = Pick<CommentThread, "anchor" | "id">;

function thread(id: string, kind: CommentThread["anchor"]["kind"] = "element"): PinThread {
  return { anchor: { kind } as CommentThread["anchor"], id };
}

function anchor(x: number, y: number, overrides: Partial<Omit<ResolvedAnchor, "detached">> = {}): ResolvedAnchor {
  return { clipped: false, detached: false, height: 0, kind: "element", width: 0, x, y, ...overrides };
}

function naiveResolve(
  threads: readonly PinThread[],
  positions: ReadonlyMap<string, AnchorPosition>,
  viewportHeight: number,
  spacing = commentPinSpacing,
): Map<string, ResolvedAnchor> {
  const spots = new Map<string, ResolvedAnchor>();
  for (const entry of threads) {
    const position = positions.get(entry.id);
    if (!position || position.detached || position.clipped || entry.anchor.kind === "page") continue;
    const taken = (y: number) => [...spots.values()].some((spot) => Math.abs(spot.x - position.x) < spacing && Math.abs(spot.y - y) < spacing);
    let y = position.y;
    while (taken(y)) y += spacing;
    if (y !== position.y && y > viewportHeight - spacing) {
      y = position.y - spacing;
      while (taken(y)) y -= spacing;
    }
    spots.set(entry.id, { ...position, y });
  }
  return spots;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("resolveCommentPinSpots", () => {
  it("skips missing, detached, clipped, and page threads", () => {
    const threads = [thread("ok"), thread("missing"), thread("detached"), thread("clipped"), thread("page", "page")];
    const positions = new Map<string, AnchorPosition>([
      ["ok", anchor(100, 100)],
      ["detached", { detached: true }],
      ["clipped", anchor(100, 100, { clipped: true })],
      ["page", anchor(100, 100, { kind: "page" })],
    ]);
    const spots = resolveCommentPinSpots(threads, positions, 800);
    expect([...spots.keys()]).toEqual(["ok"]);
    expect(spots.get("ok")).toEqual(anchor(100, 100));
  });

  it("handles negative coordinates, exact spacing boundaries, and bottom-edge upward wrap", () => {
    const threads = [
      thread("neg-a"),
      thread("neg-b"),
      thread("boundary-hit"),
      thread("boundary-clear"),
      thread("bottom-a"),
      thread("bottom-b"),
      thread("bottom-c"),
    ];
    const positions = new Map<string, ResolvedAnchor>([
      ["neg-a", anchor(-32, -32)],
      ["neg-b", anchor(-1, -1)],
      ["boundary-hit", anchor(100, 100)],
      ["boundary-clear", anchor(132, 100)],
      ["bottom-a", anchor(400, 760)],
      ["bottom-b", anchor(400, 760)],
      ["bottom-c", anchor(400, 760)],
    ]);
    const expected = naiveResolve(threads, positions, 800);
    const actual = resolveCommentPinSpots(threads, positions, 800);
    expect([...actual.entries()]).toEqual([...expected.entries()]);
    expect(actual.get("neg-b")?.y).toBe(31);
    expect(actual.get("boundary-clear")?.y).toBe(100);
    expect(actual.get("bottom-b")?.y).toBe(728);
    expect(actual.get("bottom-c")?.y).toBe(696);
  });

  it("matches the O(N^2) reference bit-for-bit across clustered, negative, and spread coordinates", () => {
    for (const seed of [1, 42, 1337]) {
      const rand = mulberry32(seed);
      const threads: PinThread[] = [];
      const positions = new Map<string, ResolvedAnchor>();
      for (let i = 0; i < 200; i++) {
        const id = `t-${i}`;
        threads.push(thread(id));
        const bucket = i % 4;
        const x = bucket === 0 ? -128 + rand() * 96 : bucket === 1 ? 250 + (rand() - 0.5) * 20 : bucket === 2 ? 600 + Math.floor(rand() * 2) * 32 : rand() * 1400;
        const y = bucket === 0 ? -96 + rand() * 96 : bucket === 1 ? 740 + (rand() - 0.5) * 60 : bucket === 2 ? 300 + (rand() - 0.5) * 16 : rand() * 800;
        positions.set(id, anchor(x, y));
      }
      const expected = naiveResolve(threads, positions, 800);
      const actual = resolveCommentPinSpots(threads, positions, 800);
      expect([...actual.entries()]).toEqual([...expected.entries()]);
    }
  });
});
