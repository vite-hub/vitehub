// src/foundation/platform/position.ts
import {
  anchorable,
  anchorStyles,
  fillsLayoutViewport,
  nameAnchor,
  unnameAnchor
} from "./anchoring.js";
import { shadowRootsAround, watchMoves, watchShadowRoots } from "./moves.js";
import { opposite, physicalSide } from "./sides.js";
import { ahead, entering, registerUninherited } from "./style.js";
function renderedRect(el) {
  let rendered = el;
  if (!el.getClientRects().length) {
    if (getComputedStyle(el).display !== "contents") {
      return void 0;
    }
    rendered = el.ownerDocument.createRange();
    rendered.selectNodeContents(el);
    if (!rendered.getClientRects().length) {
      return void 0;
    }
  }
  const { x, y, width, height } = rendered.getBoundingClientRect();
  return { x, y, width, height };
}
function anchorRect(anchor) {
  const rect = "getBoundingClientRect" in anchor ? anchor.getBoundingClientRect() : { width: 0, height: 0, ...anchor };
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    left: rect.x,
    top: rect.y,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height
  };
}
var isVertical = (side) => side === "top" || side === "bottom";
function place(anchor, size, side, align, options) {
  const { sideOffset, alignOffset } = options;
  const vertical = side === "top" || side === "bottom";
  let x = 0;
  let y = 0;
  if (side === "bottom") {
    y = anchor.y + anchor.height + sideOffset;
  }
  if (side === "top") {
    y = anchor.y - size.height - sideOffset;
  }
  if (side === "right") {
    x = anchor.x + anchor.width + sideOffset;
  }
  if (side === "left") {
    x = anchor.x - size.width - sideOffset;
  }
  if (vertical) {
    if (align === "start") {
      x = anchor.x + alignOffset;
    }
    if (align === "center") {
      x = anchor.x + anchor.width / 2 - size.width / 2 + alignOffset;
    }
    if (align === "end") {
      x = anchor.x + anchor.width - size.width - alignOffset;
    }
  } else {
    if (align === "start") {
      y = anchor.y + alignOffset;
    }
    if (align === "center") {
      y = anchor.y + anchor.height / 2 - size.height / 2 + alignOffset;
    }
    if (align === "end") {
      y = anchor.y + anchor.height - size.height - alignOffset;
    }
  }
  return { x, y };
}
function overflow(side, point, size, viewport, padding) {
  if (side === "bottom") {
    return point.y + size.height - (viewport.y + viewport.height - padding);
  }
  if (side === "top") {
    return viewport.y + padding - point.y;
  }
  if (side === "right") {
    return point.x + size.width - (viewport.x + viewport.width - padding);
  }
  return viewport.x + padding - point.x;
}
function available(side, anchor, viewport, options) {
  const { sideOffset, collisionPadding: padding } = options;
  const height = side === "bottom" ? viewport.y + viewport.height - padding - (anchor.y + anchor.height + sideOffset) : side === "top" ? anchor.y - sideOffset - padding - viewport.y : viewport.height - padding * 2;
  const width = side === "right" ? viewport.x + viewport.width - padding - (anchor.x + anchor.width + sideOffset) : side === "left" ? anchor.x - sideOffset - padding - viewport.x : viewport.width - padding * 2;
  return { width: Math.max(0, width), height: Math.max(0, height) };
}
var physicalAlign = (side, align, rtl = false) => rtl && isVertical(side) && align !== "center" ? align === "start" ? "end" : "start" : align;
var clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
function computePlacement(anchor, size, visible, placement) {
  const viewport = { x: 0, y: 0, ...visible };
  const options = {
    ...placement,
    side: physicalSide(placement.side, placement.rtl)
  };
  const align = physicalAlign(options.side, options.align, options.rtl);
  let side = options.side;
  let point = place(anchor, size, side, align, options);
  const over = overflow(side, point, size, viewport, options.collisionPadding);
  if (over > 0) {
    const other = opposite[side];
    const otherPoint = place(anchor, size, other, align, options);
    if (overflow(other, otherPoint, size, viewport, options.collisionPadding) < over) {
      side = other;
      point = otherPoint;
    }
  }
  const padding = options.collisionPadding;
  const room = available(side, anchor, viewport, options);
  let inside = false;
  if (overflow(side, point, size, viewport, padding) > 0) {
    if ((side === "top" || side === "bottom") && size.height && (anchor.height >= size.height || options.inside)) {
      inside = true;
      point.y = clamp(
        clamp(
          point.y,
          viewport.y + padding,
          viewport.y + viewport.height - size.height - padding
        ),
        anchor.y,
        anchor.y + anchor.height - size.height
      );
      room.height = Math.max(0, viewport.height - padding * 2);
    } else if ((side === "left" || side === "right") && size.width && (anchor.width >= size.width || options.inside)) {
      inside = true;
      point.x = clamp(
        clamp(
          point.x,
          viewport.x + padding,
          viewport.x + viewport.width - size.width - padding
        ),
        anchor.x,
        anchor.x + anchor.width - size.width
      );
      room.width = Math.max(0, viewport.width - padding * 2);
    }
  }
  if (side === "top" || side === "bottom") {
    const x = clamp(
      point.x,
      viewport.x + padding,
      viewport.x + viewport.width - size.width - padding
    );
    point.x = x === point.x ? x : clamp(x, anchor.x - size.width, anchor.x + anchor.width);
  } else {
    const y = clamp(
      point.y,
      viewport.y + padding,
      viewport.y + viewport.height - size.height - padding
    );
    point.y = y === point.y ? y : clamp(y, anchor.y - size.height, anchor.y + anchor.height);
  }
  return {
    ...point,
    side,
    align: options.align,
    available: room,
    inside
  };
}
var stillFrames = 3;
var slowCheck = 500;
var roomVariables = ["--available-height", "--available-width"];
var roomRegistered = false;
function preparePosition() {
  if (roomRegistered) {
    return;
  }
  roomRegistered = true;
  ahead(() => registerUninherited(roomVariables));
}
function createWriter(el) {
  const written = /* @__PURE__ */ new Map();
  const changed = (name, value) => {
    if (written.get(name) === value) {
      return false;
    }
    written.set(name, value);
    return true;
  };
  return {
    style(name, value) {
      if (changed(`style:${name}`, value)) {
        el.style.setProperty(name, value);
      }
    },
    attribute(name, value) {
      if (!changed(name, value)) {
        return;
      }
      if (value === null) {
        el.removeAttribute(name);
      } else {
        el.setAttribute(name, value);
      }
    },
    reset: () => written.clear()
  };
}
function visibleViewport() {
  const visual = window.visualViewport;
  return {
    x: visual?.offsetLeft ?? 0,
    y: visual?.offsetTop ?? 0,
    width: visual?.width ?? document.documentElement.clientWidth,
    height: visual?.height ?? document.documentElement.clientHeight
  };
}
function position(anchorOrGetter, el, optionsOrGetter = {}, onAnchorHidden) {
  const read = () => typeof optionsOrGetter === "function" ? optionsOrGetter() : optionsOrGetter;
  const anchorOf = () => typeof anchorOrGetter === "function" ? anchorOrGetter() : anchorOrGetter;
  const resolve = (options) => ({
    side: options.side ?? "bottom",
    align: options.align ?? "start",
    sideOffset: Number(options.sideOffset ?? 4),
    alignOffset: Number(options.alignOffset ?? 0),
    collisionPadding: Number(options.collisionPadding ?? 8)
  });
  registerUninherited(roomVariables);
  Object.assign(el.style, {
    position: "fixed",
    inset: "auto",
    margin: "0",
    left: "0",
    top: "0"
  });
  const popup = createWriter(el);
  const style = getComputedStyle(el);
  let arrowWriter;
  let last = "";
  let insideAt = "";
  let placed = false;
  let renderedAnchor;
  let unwatched = false;
  let stopped = false;
  let watchedRoots = [];
  let unwatchRoots = () => {
  };
  let decided = false;
  let anchoring;
  let anchoredAt = { left: "0", top: "0" };
  let lastAnchorBox;
  const anchoredStyles = /* @__PURE__ */ new Set();
  function unanchor(at = { left: "0", top: "0" }) {
    if (anchoring) {
      unnameAnchor(anchoring.anchor);
    }
    anchoring = void 0;
    for (const name of anchoredStyles) {
      popup.style(name, "");
    }
    anchoredStyles.clear();
    last = "";
    popup.style("inset", "auto");
    popup.style("margin", "0");
    popup.style("left", at.left);
    popup.style("top", at.top);
  }
  function update() {
    if (stopped) {
      return false;
    }
    const options = read();
    const resolved = resolve(options);
    const arrowPadding = Number(options.arrowPadding ?? 6);
    const anchor = anchorOf();
    if (!anchor) {
      return false;
    }
    const node = "nodeType" in anchor ? anchor : void 0;
    const shown = node && renderedRect(node);
    if (node && placed && (!node.isConnected || !shown)) {
      if (anchoring) {
        unanchor(anchoredAt);
      }
      if (node.isConnected && renderedAnchor === node) {
        renderedAnchor = void 0;
        onAnchorHidden?.();
      }
      return false;
    }
    renderedAnchor = shown ? node : void 0;
    const around = node ? shadowRootsAround(node) : [];
    if (around.length !== watchedRoots.length || around.some((root, index) => root !== watchedRoots[index])) {
      unwatchRoots();
      watchedRoots = around;
      unwatchRoots = watchShadowRoots(around);
    }
    unwatched = !node && "getBoundingClientRect" in anchor;
    const viewport = visibleViewport();
    if (anchoring && (node !== anchoring.anchor || !fillsLayoutViewport(viewport))) {
      unanchor();
    }
    if (!decided) {
      decided = true;
      if (node && shown && anchorable(node, shown, el, style, viewport)) {
        anchoring = { anchor: node, name: nameAnchor(node) };
      } else {
        for (const name of leftoverStyles) {
          if (el.style.getPropertyValue(name)) {
            el.style.removeProperty(name);
          }
        }
      }
    } else if (anchoring) {
      nameAnchor(anchoring.anchor);
    }
    const first = !placed;
    const settles = first && entering.has(el);
    const transition = el.style.transition;
    if (first && !settles) {
      el.style.transition = "none";
    }
    const a = anchorRect(shown ?? anchor);
    const offsets = { width: el.offsetWidth, height: el.offsetHeight };
    const arrow = arrowOf(options);
    const arrowSize = arrow ? { width: arrow.offsetWidth, height: arrow.offsetHeight } : void 0;
    const surroundings = `${a.x},${a.y},${a.width},${a.height},${viewport.x},${viewport.y},${viewport.width},${viewport.height},${resolved.side},${resolved.align},${resolved.sideOffset},${resolved.alignOffset},${resolved.collisionPadding}`;
    const content = `${el.scrollWidth},${el.scrollHeight}`;
    const key = `${surroundings},${offsets.width},${offsets.height},${content},${arrowSize?.width ?? ""},${arrowSize?.height ?? ""},${arrowPadding}`;
    if (key === last && (!arrow || arrow === arrowWriter?.el)) {
      return false;
    }
    last = key;
    const inner = {
      left: el.clientLeft,
      top: el.clientTop,
      width: el.clientWidth,
      height: el.clientHeight
    };
    const rtl = style.direction === "rtl";
    const exact = exactSize(style, offsets);
    if (anchoring) {
      const side = physicalSide(resolved.side, rtl);
      const styles = anchorStyles(
        anchoring.name,
        side,
        physicalAlign(side, resolved.align, rtl),
        resolved,
        exact
      );
      for (const [name, value] of Object.entries(styles)) {
        anchoredStyles.add(name);
        popup.style(name, value);
      }
    }
    const box = untransformed(el.getBoundingClientRect(), exact, style);
    const { scale } = box;
    let size = {
      width: exact.width * scale.x,
      height: exact.height * scale.y
    };
    const placement = {
      ...resolved,
      inside: insideAt === surroundings,
      sideOffset: resolved.sideOffset * (isVertical(resolved.side) ? scale.y : scale.x),
      alignOffset: resolved.alignOffset * (isVertical(resolved.side) ? scale.x : scale.y),
      rtl
    };
    const anchorBox = { x: a.x, y: a.y, width: a.width, height: a.height };
    let result = computePlacement(anchorBox, size, viewport, placement);
    const vertical = isVertical(result.side);
    const length = vertical ? "height" : "width";
    const room = vertical ? "--available-height" : "--available-width";
    const given = el.style.getPropertyValue(room);
    let outgrew = false;
    if (exact[length] >= parseFloat(given) - 1) {
      const larger = computePlacement(
        anchorBox,
        { ...size, [length]: size[length] + 1 },
        viewport,
        placement
      );
      if (larger.side !== result.side) {
        const lengthScale = vertical ? scale.y : scale.x;
        el.style.setProperty(
          room,
          `${larger.available[length] / lengthScale}px`
        );
        const measured = exactSize(style, {
          width: el.offsetWidth,
          height: el.offsetHeight
        });
        el.style.setProperty(room, given);
        const grown = { ...size, [length]: measured[length] * lengthScale };
        const flipped = computePlacement(anchorBox, grown, viewport, placement);
        if (flipped.side !== result.side) {
          size = grown;
          result = flipped;
          outgrew = true;
        }
      }
    }
    insideAt = result.inside ? surroundings : "";
    const previous = lastAnchorBox;
    lastAnchorBox = anchorBox;
    const near = (point) => Math.abs(box.x - point.x) <= 1 && Math.abs(box.y - point.y) <= 1;
    if (anchoring) {
      const caughtUp = near(result);
      const behind = !caughtUp && (outgrew || !!previous && near(computePlacement(previous, size, viewport, placement)));
      if (!caughtUp && !behind) {
        unanchor();
        if (!settles) {
          el.style.transition = transition;
        }
        return update();
      }
      if (behind) {
        last = "";
      }
      anchoredAt = {
        left: `${parseFloat(style.left) + parseFloat(style.marginLeft)}px`,
        top: `${parseFloat(style.top) + parseFloat(style.marginTop)}px`
      };
    } else {
      const origin = {
        x: box.x - (parseFloat(style.left) || 0) * scale.x,
        y: box.y - (parseFloat(style.top) || 0) * scale.y
      };
      const ratio = el.ownerDocument.defaultView?.devicePixelRatio || 1;
      const snap = (value) => Math.round(value * ratio) / ratio;
      popup.style("left", `${snap((result.x - origin.x) / scale.x)}px`);
      popup.style("top", `${snap((result.y - origin.y) / scale.y)}px`);
    }
    const across = isVertical(result.side) ? scale.x : scale.y;
    if (first) {
      placed = true;
      if (!settles) {
        void style.left;
        el.style.transition = transition;
      }
    }
    popup.attribute("data-side", result.side);
    popup.attribute("data-align", result.align);
    popup.style("--available-height", `${result.available.height / scale.y}px`);
    popup.style("--available-width", `${result.available.width / scale.x}px`);
    popup.style("--anchor-width", `${a.width / scale.x}px`);
    popup.style("--anchor-height", `${a.height / scale.y}px`);
    const [originX, originY] = transformOrigin(
      result.side,
      result.align,
      rtl,
      a,
      size,
      result
    );
    popup.style(
      "--transform-origin",
      `${Math.round(originX / scale.x)}px ${Math.round(originY / scale.y)}px`
    );
    const paddingBox = {
      x: result.x + inner.left * scale.x,
      y: result.y + inner.top * scale.y,
      width: inner.width * scale.x,
      height: inner.height * scale.y
    };
    const edge = arrowOffset(a, paddingBox, result.side, arrowPadding * across);
    popup.style("--arrow-offset", `${Math.round(edge / across)}px`);
    if (arrow && arrowSize) {
      const box2 = { ...paddingBox, ...size };
      const length2 = {
        width: arrowSize.width * scale.x,
        height: arrowSize.height * scale.y
      };
      const placed2 = computeArrow(
        a,
        box2,
        length2,
        result.side,
        arrowPadding * across
      );
      const offset = Math.round(placed2.offset / across);
      if (arrowWriter?.el !== arrow) {
        arrowWriter = { el: arrow, write: createWriter(arrow) };
      }
      const { write } = arrowWriter;
      write.style("position", "absolute");
      write.style("left", isVertical(result.side) ? `${offset}px` : "");
      write.style("top", isVertical(result.side) ? "" : `${offset}px`);
      write.attribute("data-side", result.side);
      write.attribute("data-align", result.align);
      write.attribute("data-arrow-clamped", placed2.clamped ? "" : null);
    }
    return true;
  }
  let frame = 0;
  let still = 0;
  function loop() {
    frame = 0;
    still = update() ? 0 : still + 1;
    if (still < stillFrames || unwatched) {
      frame = requestAnimationFrame(loop);
    }
  }
  function wake() {
    still = 0;
    frame ||= requestAnimationFrame(loop);
  }
  const unwatch = watchMoves(wake, el);
  const slow = setInterval(() => frame || update() && wake(), slowCheck);
  update();
  wake();
  const stop = () => {
    cancelAnimationFrame(frame);
    clearInterval(slow);
    unwatch();
    unwatchRoots();
    watchedRoots = [];
    stopped = true;
  };
  const initial = read();
  let asked = optionsKey(initial);
  let askedArrow = arrowOf(initial);
  function follow() {
    const options = read();
    const next = optionsKey(options);
    const arrow = arrowOf(options);
    if (next === asked && arrow === askedArrow) {
      return;
    }
    asked = next;
    askedArrow = arrow;
    wake();
  }
  return Object.assign(stop, {
    follow,
    place() {
      placed = false;
      last = "";
      popup.reset();
      arrowWriter?.write.reset();
      update();
    }
  });
}
var leftoverStyles = [
  "position-anchor",
  "position-try-fallbacks",
  "position-visibility"
];
var arrowOf = (options) => typeof options.arrow === "function" ? options.arrow() : options.arrow;
var optionsKey = (options) => [
  options.side,
  options.align,
  options.sideOffset,
  options.alignOffset,
  options.collisionPadding,
  options.arrowPadding
].join();
function exactSize(style, offsets) {
  const px = (name) => parseFloat(style.getPropertyValue(name)) || 0;
  const edges = (start, end) => style.boxSizing === "border-box" ? 0 : px(`padding-${start}`) + px(`padding-${end}`) + px(`border-${start}-width`) + px(`border-${end}-width`);
  const width = parseFloat(style.width) + edges("left", "right");
  const height = parseFloat(style.height) + edges("top", "bottom");
  const exact = {
    width: Math.abs(width - offsets.width) < 1,
    height: Math.abs(height - offsets.height) < 1
  };
  return {
    width: exact.width ? width : offsets.width,
    height: exact.height ? height : offsets.height,
    exact
  };
}
var angle = (value) => {
  const number = parseFloat(value) || 0;
  if (value.endsWith("turn")) {
    return number * 2 * Math.PI;
  }
  if (value.endsWith("grad")) {
    return number * Math.PI / 200;
  }
  if (value.endsWith("rad")) {
    return number;
  }
  return number * Math.PI / 180;
};
var remainingScale = (shown, whole, exact = false) => whole > 0.01 && Math.abs(shown - whole) >= (exact ? 0.05 : 1) ? shown / whole : 1;
function untransformed(rect, size, style) {
  const hasTranslate = !!style.translate && style.translate !== "none";
  const hasRotate = !!style.rotate && style.rotate !== "none";
  const hasScale = !!style.scale && style.scale !== "none";
  const hasTransform = !!style.transform && style.transform !== "none";
  if (!hasTranslate && !hasRotate && !hasScale && !hasTransform) {
    return {
      x: rect.x,
      y: rect.y,
      scale: {
        x: remainingScale(rect.width, size.width, size.exact?.width),
        y: remainingScale(rect.height, size.height, size.exact?.height)
      }
    };
  }
  const [originX = 0, originY = 0] = style.transformOrigin.split(" ").map((part) => parseFloat(part) || 0);
  const length = (part, whole) => !part ? 0 : part.endsWith("%") ? parseFloat(part) / 100 * whole : parseFloat(part) || 0;
  const moves = hasTranslate ? style.translate.split(" ") : [];
  const moveX = length(moves[0], size.width);
  const moveY = length(moves[1], size.height);
  const turn = hasRotate ? style.rotate.split(" ") : [];
  const named = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[turn[0]];
  const [kx, ky, kz] = named ?? (turn.length === 4 ? turn.slice(0, 3).map(parseFloat) : [0, 0, 1]);
  const axis = Math.hypot(kx, ky, kz) || 1;
  const [ux, uy, uz] = [kx / axis, ky / axis, kz / axis];
  const radians = turn.length ? angle(turn[turn.length - 1]) : 0;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const r = [
    cos + (1 - cos) * ux * ux,
    (1 - cos) * ux * uy - sin * uz,
    (1 - cos) * ux * uy + sin * uz,
    cos + (1 - cos) * uy * uy
  ];
  const [scaleX = 1, scaleY = scaleX] = hasScale ? style.scale.split(" ").map(parseFloat) : [];
  const matrix = hasTransform ? /^matrix(3d)?\((.*)\)$/.exec(style.transform) : null;
  const m = matrix?.[2].split(",").map(parseFloat) ?? [];
  const [a, b, c, d, e, f, p, q, w] = !matrix ? [1, 0, 0, 1, 0, 0, 0, 0, 1] : matrix[1] ? [m[0], m[1], m[4], m[5], m[12], m[13], m[3], m[7], m[15]] : [...m, 0, 0, 1];
  const corner = (x, y) => {
    const [dx, dy] = [x - originX, y - originY];
    const depth = p * dx + q * dy + w || 1;
    const tx = scaleX * (a * dx + c * dy + e) / depth;
    const ty = scaleY * (b * dx + d * dy + f) / depth;
    return [
      originX + moveX + r[0] * tx + r[1] * ty,
      originY + moveY + r[2] * tx + r[3] * ty
    ];
  };
  const corners = [
    corner(0, 0),
    corner(size.width, 0),
    corner(0, size.height),
    corner(size.width, size.height)
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const scale = {
    x: remainingScale(rect.width, Math.max(...xs) - left, size.exact?.width),
    y: remainingScale(rect.height, Math.max(...ys) - top, size.exact?.height)
  };
  return { x: rect.x - scale.x * left, y: rect.y - scale.y * top, scale };
}
function computeArrow(anchor, popup, arrow, side, padding) {
  const vertical = side === "top" || side === "bottom";
  const length = vertical ? arrow.width : arrow.height;
  const center = vertical ? anchor.x + anchor.width / 2 - popup.x : anchor.y + anchor.height / 2 - popup.y;
  const ideal = center - length / 2;
  const max = (vertical ? popup.width : popup.height) - length - padding;
  const offset = Math.max(padding, Math.min(ideal, max));
  return { offset: Math.round(offset), clamped: Math.abs(offset - ideal) > 0.5 };
}
function arrowOffset(anchor, box, side, padding) {
  const vertical = side === "top" || side === "bottom";
  const center = vertical ? anchor.x + anchor.width / 2 - box.x : anchor.y + anchor.height / 2 - box.y;
  const length = vertical ? box.width : box.height;
  return Math.round(
    Math.min(Math.max(center, padding), Math.max(padding, length - padding))
  );
}
function transformOrigin(side, align, rtl, a, size, point) {
  if (side === "top" || side === "bottom") {
    const start = rtl ? a.right - point.x : a.left - point.x;
    const end = rtl ? a.left - point.x : a.right - point.x;
    const x = align === "center" ? a.left + a.width / 2 - point.x : align === "start" ? start : end;
    if (point.inside) {
      return [x, side === "bottom" ? 0 : size.height];
    }
    return [x, (side === "bottom" ? a.bottom : a.top) - point.y];
  }
  const y = align === "center" ? a.top + a.height / 2 - point.y : align === "start" ? a.top - point.y : a.bottom - point.y;
  if (point.inside) {
    return [side === "right" ? 0 : size.width, y];
  }
  return [(side === "right" ? a.right : a.left) - point.x, y];
}
export {
  anchorRect,
  arrowOffset,
  computeArrow,
  computePlacement,
  exactSize,
  position,
  preparePosition,
  untransformed
};
