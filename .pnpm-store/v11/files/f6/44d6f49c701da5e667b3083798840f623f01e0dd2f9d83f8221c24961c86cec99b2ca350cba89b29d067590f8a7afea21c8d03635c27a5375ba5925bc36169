// src/foundation/drag-and-drop/auto-scroll.ts
var scrollable = (el, axis) => {
  const style = getComputedStyle(el);
  const overflow = axis === "x" ? style.overflowX : style.overflowY;
  return /auto|scroll|overlay/.test(overflow) && (axis === "x" ? el.scrollWidth > el.clientWidth : el.scrollHeight > el.clientHeight);
};
var sidesOf = (inset) => typeof inset === "number" ? { top: inset, right: inset, bottom: inset, left: inset } : {
  top: inset?.top ?? 0,
  right: inset?.right ?? 0,
  bottom: inset?.bottom ?? 0,
  left: inset?.left ?? 0
};
function velocity(at, start, end, edge, speed) {
  const band = Math.min(edge, (end - start) / 3);
  if (at < start + band) {
    return -speed * Math.min(1, (start + band - at) / band);
  }
  if (at > end - band) {
    return speed * Math.min(1, (at - (end - band)) / band);
  }
  return 0;
}
function createAutoScroll(options = {}) {
  let point = null;
  let frame = 0;
  let starts = /* @__PURE__ */ new Map();
  let last = null;
  const isPage = (el) => el === (document.scrollingElement ?? document.documentElement);
  const positionOf = (el) => isPage(el) ? { x: window.scrollX, y: window.scrollY } : { x: el.scrollLeft, y: el.scrollTop };
  const scrollBy = (el, axis, by) => {
    const before = positionOf(el);
    if (!starts.has(el)) {
      starts.set(el, before);
    }
    if (isPage(el)) {
      window.scrollBy(axis === "x" ? by : 0, axis === "y" ? by : 0);
    } else if (axis === "x") {
      el.scrollLeft += by;
    } else {
      el.scrollTop += by;
    }
    return positionOf(el)[axis] !== before[axis];
  };
  function tick() {
    frame = 0;
    if (!point || typeof document === "undefined") {
      return;
    }
    const edge = options.edge ?? 48;
    const speed = options.speed ?? 18;
    let moved = false;
    const ignored = options.ignore?.();
    const hit = document.elementsFromPoint(point.x, point.y).find((hit2) => !ignored?.contains(hit2)) ?? null;
    let el = hit;
    if (last?.isConnected && (!hit || hit !== last && hit.contains(last))) {
      el = last;
    } else {
      let under = hit;
      while (under && !(scrollable(under, "x") || scrollable(under, "y"))) {
        under = under.parentElement;
      }
      last = under;
    }
    const done = { x: false, y: false };
    while (el && !(done.x && done.y)) {
      const rect = el.getBoundingClientRect();
      let inset;
      for (const axis of ["x", "y"]) {
        const across = axis === "x" ? point.y >= rect.top && point.y <= rect.bottom : point.x >= rect.left && point.x <= rect.right;
        if (done[axis] || !across || !scrollable(el, axis)) {
          continue;
        }
        inset ??= sidesOf(options.inset?.(el));
        const v = axis === "x" ? velocity(
          point.x,
          rect.left + inset.left,
          rect.right - inset.right,
          edge,
          speed
        ) : velocity(
          point.y,
          rect.top + inset.top,
          rect.bottom - inset.bottom,
          edge,
          speed
        );
        if (v && scrollBy(el, axis, v)) {
          done[axis] = moved = true;
        }
      }
      el = el.parentElement;
    }
    const page = document.scrollingElement ?? document.documentElement;
    if (!done.y) {
      const inset = sidesOf(options.inset?.(page));
      const v = velocity(
        point.y,
        inset.top,
        window.innerHeight - inset.bottom,
        edge,
        speed
      );
      if (v && scrollBy(page, "y", v)) {
        moved = true;
      }
    }
    if (moved) {
      options.onScroll?.({
        scrolled: [...starts].map(([scroller, start]) => {
          const at = positionOf(scroller);
          return { scroller, x: at.x - start.x, y: at.y - start.y };
        })
      });
      frame = requestAnimationFrame(tick);
    }
  }
  return {
    /** The pointer moved to `x`, `y` in viewport pixels. Starts scrolling if it's near an edge. */
    update(x, y) {
      point = { x, y };
      if (!frame) {
        frame = requestAnimationFrame(tick);
      }
    },
    /** Stops scrolling, like when the drag ends. */
    stop() {
      point = null;
      last = null;
      starts = /* @__PURE__ */ new Map();
      if (frame) {
        cancelAnimationFrame(frame);
      }
      frame = 0;
    }
  };
}
export {
  createAutoScroll
};
