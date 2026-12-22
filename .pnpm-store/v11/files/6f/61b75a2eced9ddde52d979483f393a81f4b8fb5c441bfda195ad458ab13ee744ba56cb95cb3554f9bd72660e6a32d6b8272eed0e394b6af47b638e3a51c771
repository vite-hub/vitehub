// src/foundation/shortcuts/shortcut-slot.ts
import { formatShortcut, isApple } from "../platform/platform.js";
import { elements } from "../kernel/elements.js";
import { partsOf } from "../kernel/part.js";
import {
  shortcuts
} from "./shortcuts.js";
function shortcutText(shortcut, apple) {
  return shortcut ? formatShortcut(shortcut, apple) : "";
}
function adoptPlatform(store) {
  queueMicrotask(
    () => store.get().apple !== isApple() && store.set({ apple: isApple() })
  );
}
function bindPartShortcut(keys, handler, options, onProps, store) {
  let current;
  let off;
  const update = () => {
    const next = keys() || void 0;
    if (next === current) {
      return;
    }
    off?.();
    current = next;
    if (next) {
      if (store) {
        adoptPlatform(store);
      }
      off = shortcuts.register(next, handler, options);
    } else {
      off = void 0;
    }
  };
  update();
  const unwatch = onProps(update);
  return () => {
    unwatch();
    off?.();
  };
}
function shortcutOf(context, slot, el, { beside = false } = {}) {
  const parts = "parts" in context ? context : { parts: () => partsOf(context) };
  const owner = elements(parts, slot).find(
    (entry) => entry.el.contains(el) || beside && !!el.parentElement?.contains(entry.el)
  );
  return owner?.props?.shortcut;
}
function shortcutSlot(slot, inherited) {
  return slot({
    props: { shortcut: "string" },
    state: (state, part) => ({
      text: shortcutText(part.props.shortcut ?? inherited(state), state.apple)
    }),
    attrs: () => ({ "aria-hidden": "true", translate: "no" }),
    asleep(el, part) {
      const { store, props } = part;
      adoptPlatform(store);
      if (el.childNodes.length) {
        return;
      }
      const write = () => {
        const state = store.get();
        el.textContent = shortcutText(
          props.shortcut ?? inherited(state, el, part),
          state.apple
        );
      };
      write();
      const off = store.subscribe(write);
      return () => {
        off();
        el.textContent = "";
      };
    }
  });
}
export {
  adoptPlatform,
  bindPartShortcut,
  shortcutOf,
  shortcutSlot
};
