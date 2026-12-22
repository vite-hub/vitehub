// src/foundation/kernel/watchers.ts
import { whenKept } from "./keep.js";
var watchers = {};
var earlier = /* @__PURE__ */ new Set();
var watchLater = /* @__PURE__ */ new WeakMap();
function watchWhileKept(instance, parts, definition, options) {
  whenKept(() => {
    let unwatch;
    let waiting;
    let entry;
    if (watchers.add) {
      unwatch = watchers.add(instance, parts, definition, options);
    } else if (typeof document !== "undefined") {
      earlier.add(waiting = new WeakRef(instance));
      entry = { parts, definition, options };
      watchLater.set(instance, entry);
      if (earlier.size % 1e3 === 0) {
        for (const old of earlier) {
          if (!old.deref()) {
            earlier.delete(old);
          }
        }
      }
    }
    return () => {
      ;
      (unwatch ?? entry?.unwatch)?.();
      unwatch = void 0;
      if (entry) {
        entry.unwatch = void 0;
      }
      if (waiting) {
        earlier.delete(waiting);
        waiting = void 0;
      }
    };
  });
}
function watchEarlier() {
  for (const ref of earlier) {
    earlier.delete(ref);
    const instance = ref.deref();
    const entry = instance && watchLater.get(instance);
    if (instance && entry) {
      entry.unwatch = watchers.add?.(
        instance,
        entry.parts,
        entry.definition,
        entry.options
      );
    }
  }
}
export {
  watchEarlier,
  watchWhileKept,
  watchers
};
