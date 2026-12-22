// src/foundation/direct-manipulation/move.ts
import { announce } from "../platform/announce.js";
import { createDragSession, dragThreshold } from "../drag-and-drop/pointer.js";
function moveMessage({ keys, label, at }) {
  return `${keys.length > 1 ? `${keys.length} items` : label} moved to ${at.x}, ${at.y}.`;
}
var arrows = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0]
};
function createMove(context, options) {
  const { store } = context;
  const positions = () => store.get()[options.key] ?? {};
  const setDraft = (draft, event) => {
    store.set({ [options.draft]: draft });
    options.onDraftChange?.(draft, { event });
  };
  const drags = createDragSession(context.onDestroy);
  const group = (key) => (options.group?.(key) ?? [key]).filter((k) => !options.disabled?.(k));
  const place = (key, x, y, round) => {
    let point = {
      x: Math.round(x / round) * round,
      y: Math.round(y / round) * round
    };
    const box = options.bounds?.(key);
    if (box) {
      point = {
        x: Math.min(box.maxX, Math.max(box.minX, point.x)),
        y: Math.min(box.maxY, Math.max(box.minY, point.y))
      };
    }
    return point;
  };
  const api = {
    /** Moves items by an offset, in one change. Returns whether it went through. */
    moveBy(keys, dx, dy, details = { reason: "imperative" }) {
      const current = positions();
      const next = { ...current };
      const round = details.reason === "imperative" ? 1 : options.step?.() ?? 1;
      for (const key of keys) {
        const at = current[key] ?? { x: 0, y: 0 };
        next[key] = place(key, at.x + dx, at.y + dy, round);
      }
      if (keys.every(
        (key) => next[key].x === current[key]?.x && next[key].y === current[key]?.y
      )) {
        return false;
      }
      const done = options.set(next, details);
      if (done && keys.length) {
        const label = options.label?.(keys[0]) ?? keys[0];
        announce(
          (options.message ?? moveMessage)({ keys, label, at: next[keys[0]] }),
          {
            priority: "assertive"
          }
        );
      }
      return done;
    },
    /** Moves one item to a point. */
    moveTo(key, point, details = { reason: "imperative" }) {
      const at = positions()[key] ?? { x: 0, y: 0 };
      return api.moveBy([key], point.x - at.x, point.y - at.y, details);
    },
    /** Alt with an arrow nudges the item's group. Returns whether it handled the key. */
    keydown(event, key) {
      const direction = arrows[event.key];
      if (!direction || !event.altKey || options.disabled?.(key)) {
        return false;
      }
      event.preventDefault();
      const step = options.step?.() ?? 1;
      const by = event.shiftKey ? options.largeStep?.() ?? step * 10 : step;
      api.moveBy(group(key), direction[0] * by, direction[1] * by, {
        reason: "move-key",
        event
      });
      return true;
    },
    /** Starts a drag once the pointer moves past `dragThreshold`, so a click stays a click. Escape puts the items back. */
    pointerdown(event, key, el) {
      if (!drags.accepts(event) || options.disabled?.(key)) {
        return;
      }
      const startX = event.clientX;
      const startY = event.clientY;
      drags.start(el, event, {
        threshold: dragThreshold,
        cancelOnEscape: true,
        onStart: (start) => {
          setDraft({ keys: group(key), dx: 0, dy: 0 }, start);
        },
        onMove: ({ x, y, event: move }) => {
          const draft = store.get()[options.draft];
          if (!draft) {
            return;
          }
          const scale = options.scale?.() ?? 1;
          const offset = {
            dx: (x - startX) / scale,
            dy: (y - startY) / scale
          };
          const { keys } = draft;
          setDraft(
            {
              keys,
              ...options.snap?.(offset, { keys, event: move }) ?? offset
            },
            move
          );
        },
        onEnd: (end, canceled) => {
          const draft = store.get()[options.draft];
          if (!draft) {
            return;
          }
          setDraft(null, end);
          if (!canceled && (draft.dx || draft.dy)) {
            api.moveBy(draft.keys, draft.dx, draft.dy, {
              reason: "drag",
              event: end
            });
          }
        }
      });
    },
    /** Whether a pointer is dragging the item. */
    dragging(state, key) {
      return !!state[options.draft]?.keys.includes(key);
    },
    /** The dragged item's offset, as a `style` attribute for a slot's `live`, or `undefined`. */
    style(state, key) {
      const draft = state[options.draft];
      if (!draft?.keys.includes(key)) {
        return void 0;
      }
      return `translate:${draft.dx}px ${draft.dy}px;--move-x:${draft.dx}px;--move-y:${draft.dy}px`;
    }
  };
  return api;
}
export {
  createMove,
  moveMessage
};
