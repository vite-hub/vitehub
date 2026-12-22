// src/foundation/kernel/selects.ts
import { view } from "./part.js";
import { subscribeSkipping } from "./store.js";
var isReader = (values) => typeof values === "object" && values !== null && !Array.isArray(values);
var narrowedStores = /* @__PURE__ */ new WeakMap();
function narrowedOf(store) {
  const found = narrowedStores.get(store);
  if (found) {
    return found;
  }
  const narrowed = {
    selectors: /* @__PURE__ */ new Map(),
    selecting: /* @__PURE__ */ new Map()
  };
  narrowedStores.set(store, narrowed);
  store.setFanout((changed, previous, liveOnly, delivered) => {
    const state = store.get();
    const keys = changed;
    let activeSelectors;
    const notify = (value) => {
      const selector = activeSelectors?.get(String(value));
      if (typeof selector === "function") {
        selector(liveOnly, delivered, keys);
      } else if (selector) {
        for (const listener of selector) {
          listener(liveOnly, delivered, keys);
        }
      }
    };
    for (let index = 0; index < changed.length; index++) {
      const key = changed[index];
      const movers = narrowed.selecting.get(key);
      if (!movers) {
        continue;
      }
      activeSelectors = narrowed.selectors.get(key);
      const before = previous[key];
      for (const [moved, { naming }] of movers) {
        if (moved(before, state[key], notify) === true) {
          for (const listener of naming) {
            listener(liveOnly, delivered, keys);
          }
        }
      }
    }
  });
  return narrowed;
}
function encodeSelected(value) {
  if (typeof value === "string") {
    return `s${value.length}:${value}`;
  }
  if (typeof value === "number") {
    return `n:${value}`;
  }
  if (typeof value === "boolean") {
    return value ? "t" : "f";
  }
  if (value === null) {
    return "0";
  }
  if (value === void 0) {
    return "u";
  }
  return `o:${String(value)}`;
}
function selects(reads) {
  const narrowing = Object.entries(reads).filter(
    ([, values]) => isReader(values) || typeof values === "function" || values.length > 0
  );
  const valuesOf = (values, partView) => isReader(values) ? values.values(partView) : typeof values === "function" ? values(partView) : values;
  const moverOf = (key) => {
    const reader = reads[key];
    return isReader(reader) ? reader.moved : eachMoved;
  };
  const formatValues = (values) => {
    let out = `${values.length}:`;
    for (let index = 0; index < values.length; index++) {
      if (index) {
        out += ",";
      }
      out += encodeSelected(values[index]);
    }
    return out;
  };
  const staticKey = !narrowing.length ? "" : narrowing.every(([, values]) => Array.isArray(values)) ? narrowing.map(
    ([key, values]) => `${String(key)}=${formatValues(values)}`
  ).join("|") : void 0;
  return {
    /**
     * The values a part reads `key` by, an empty list for a key it never
     * reads, or nothing for a key it reads whole: one it doesn't list, or one
     * read by name, since only its reader knows what a change reaches.
     */
    reading(part, props, key) {
      const values = Object.hasOwn(reads, key) ? reads[key] : void 0;
      if (values === void 0 || isReader(values)) {
        return void 0;
      }
      const list = typeof values === "function" ? values(view(part, props)) : values;
      return list;
    },
    /** The values a part selects on, which it subscribes again for when they change. */
    selection(part, props) {
      if (staticKey !== void 0) {
        return staticKey;
      }
      const partView = view(part, props);
      let out = "";
      for (let index = 0; index < narrowing.length; index++) {
        const [key, source] = narrowing[index];
        if (index) {
          out += "|";
        }
        out += `${String(key)}=${formatValues(valuesOf(source, partView))}`;
      }
      return out;
    },
    /**
     * Runs `listener` when a change can affect the part: a key it selects on
     * took or left one of its values, or any other key changed. Every part of
     * the slot skips the listed keys as one group.
     */
    subscribe(part, listener, props) {
      const { store } = part;
      const leaveSkipping = subscribeSkipping(store, reads, listener);
      if (!narrowing.length) {
        return leaveSkipping;
      }
      const narrowed = narrowedOf(store);
      const partView = view(part, props);
      const joined = [];
      for (let index = 0; index < narrowing.length; index++) {
        const [key, source] = narrowing[index];
        const values = valuesOf(source, partView);
        const moved = moverOf(key);
        joined.push([key, values, moved]);
        for (let i = 0; i < values.length; i++) {
          enter(narrowed, key, values[i], listener, moved);
        }
        if (moved !== eachMoved) {
          hold(narrowed, key, moved, listener);
        }
      }
      let subscribed = true;
      return () => {
        if (!subscribed) {
          return;
        }
        subscribed = false;
        leaveSkipping();
        for (let index = 0; index < joined.length; index++) {
          const [key, values, moved] = joined[index];
          for (let i = 0; i < values.length; i++) {
            leave(narrowed, key, values[i], listener, moved);
          }
          if (moved !== eachMoved) {
            release(narrowed, key, moved, listener);
          }
        }
      };
    }
  };
}
function select(store, key, value, listener) {
  const narrowed = narrowedOf(store);
  enter(narrowed, key, value, listener, eachMoved);
  let selecting = true;
  return () => {
    if (selecting) {
      selecting = false;
      leave(narrowed, key, value, listener, eachMoved);
    }
  };
}
function enter(narrowed, key, value, listener, moved) {
  hold(narrowed, key, moved);
  let selectors = narrowed.selectors.get(key);
  if (!selectors) {
    narrowed.selectors.set(key, selectors = /* @__PURE__ */ new Map());
  }
  const name = String(value);
  const selector = selectors.get(name);
  if (!selector) {
    selectors.set(name, listener);
  } else if (typeof selector === "function") {
    if (selector !== listener) {
      selectors.set(name, /* @__PURE__ */ new Set([selector, listener]));
    }
  } else {
    selector.add(listener);
  }
}
function leave(narrowed, key, value, listener, moved) {
  const selectors = narrowed.selectors.get(key);
  const name = String(value);
  const selector = selectors?.get(name);
  if (selector === listener) {
    selectors.delete(name);
  } else if (typeof selector === "object") {
    selector.delete(listener);
    if (!selector.size) {
      selectors.delete(name);
    }
  }
  if (selectors && !selectors.size) {
    narrowed.selectors.delete(key);
  }
  release(narrowed, key, moved);
}
function hold({ selecting }, key, moved, reader) {
  let movers = selecting.get(key);
  if (!movers) {
    selecting.set(key, movers = /* @__PURE__ */ new Map());
  }
  let mover = movers.get(moved);
  if (!mover) {
    movers.set(moved, mover = { held: 0, naming: /* @__PURE__ */ new Set() });
  }
  mover.held++;
  if (reader) {
    mover.naming.add(reader);
  }
}
function release({ selecting }, key, moved, reader) {
  const movers = selecting.get(key);
  const mover = movers?.get(moved);
  if (!movers || !mover) {
    return;
  }
  if (reader) {
    mover.naming.delete(reader);
  }
  if (--mover.held) {
    return;
  }
  movers.delete(moved);
  if (!movers.size) {
    selecting.delete(key);
  }
}
function eachMoved(before, after, notify) {
  if (before == null) {
    before = emptyLike(after, before);
  } else if (after == null) {
    after = emptyLike(before, after);
  }
  if (isRecord(before) && isRecord(after)) {
    for (const name in before) {
      if (!Object.hasOwn(after, name) || !Object.is(before[name], after[name])) {
        notify(name);
      }
    }
    for (const name in after) {
      if (!Object.hasOwn(before, name)) {
        notify(name);
      }
    }
    return;
  }
  if (!Array.isArray(before) || !Array.isArray(after)) {
    notify(before);
    notify(after);
    return;
  }
  let start = 0;
  let end = 0;
  while (start < before.length && before[start] === after[start]) {
    start++;
  }
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) {
    end++;
  }
  for (let index = start; index < before.length - end; index++) {
    notify(before[index]);
  }
  for (let index = start; index < after.length - end; index++) {
    notify(after[index]);
  }
}
var isRecord = (value) => !!value && Object.getPrototypeOf(value) === Object.prototype;
var noItems = [];
var noEntries = {};
var emptyLike = (other, missing) => Array.isArray(other) ? noItems : isRecord(other) ? noEntries : missing;
export {
  eachMoved,
  select,
  selects
};
