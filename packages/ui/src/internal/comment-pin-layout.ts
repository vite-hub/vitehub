import type { AnchorPosition, CommentThread, ResolvedAnchor } from "@vite-hub/comments/client";

export const commentPinSpacing = 32;

function bucketTaken(bucket: readonly ResolvedAnchor[] | undefined, x: number, y: number, spacing: number): boolean {
  if (!bucket) return false;
  for (let i = 0; i < bucket.length; i++) {
    const spot = bucket[i]!;
    if (Math.abs(spot.x - x) < spacing && Math.abs(spot.y - y) < spacing) return true;
  }
  return false;
}

/**
 * Places non-detached, non-clipped, non-page comment pins without overlapping within `spacing` pixels
 * in both axes. Uses a `spacing × spacing` spatial hash grid so each collision probe inspects only the
 * 3×3 neighboring cells (`O(1)` per probe, identical coordinates to scanning all placed pins).
 */
export function resolveCommentPinSpots(
  threads: readonly Pick<CommentThread, "anchor" | "id">[],
  positions: ReadonlyMap<string, AnchorPosition>,
  viewportHeight: number,
  spacing = commentPinSpacing,
): Map<string, ResolvedAnchor> {
  const spots = new Map<string, ResolvedAnchor>();
  const grid = new Map<number, Map<number, ResolvedAnchor[]>>();

  const taken = (
    x: number,
    y: number,
    colLeft: Map<number, ResolvedAnchor[]> | undefined,
    colMid: Map<number, ResolvedAnchor[]> | undefined,
    colRight: Map<number, ResolvedAnchor[]> | undefined,
  ): boolean => {
    const cy = Math.floor(y / spacing);
    for (let dy = -1; dy <= 1; dy++) {
      const row = cy + dy;
      if (
        (colLeft && bucketTaken(colLeft.get(row), x, y, spacing)) ||
        (colMid && bucketTaken(colMid.get(row), x, y, spacing)) ||
        (colRight && bucketTaken(colRight.get(row), x, y, spacing))
      ) return true;
    }
    return false;
  };

  for (const thread of threads) {
    const position = positions.get(thread.id);
    if (!position || position.detached || position.clipped || thread.anchor.kind === "page") continue;
    const cx = Math.floor(position.x / spacing);
    const colLeft = grid.get(cx - 1);
    const colMid = grid.get(cx);
    const colRight = grid.get(cx + 1);
    let y = position.y;
    if (colLeft || colMid || colRight) {
      while (taken(position.x, y, colLeft, colMid, colRight)) y += spacing;
      if (y !== position.y && y > viewportHeight - spacing) {
        y = position.y - spacing;
        while (taken(position.x, y, colLeft, colMid, colRight)) y -= spacing;
      }
    }
    const placed: ResolvedAnchor = { ...position, y };
    spots.set(thread.id, placed);
    const cy = Math.floor(y / spacing);
    let col = colMid;
    if (!col) {
      col = new Map();
      grid.set(cx, col);
    }
    const bucket = col.get(cy);
    if (bucket) bucket.push(placed);
    else col.set(cy, [placed]);
  }

  return spots;
}
