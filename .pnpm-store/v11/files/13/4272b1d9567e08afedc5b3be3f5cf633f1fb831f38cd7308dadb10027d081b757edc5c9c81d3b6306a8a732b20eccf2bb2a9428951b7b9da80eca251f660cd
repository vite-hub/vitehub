// src/foundation/lists/stick-to-bottom.ts
import { isEditing } from "../kernel/events.js";
function createStickToBottom(options = {}) {
  let state = {
    following: options.initial ?? true,
    atBottom: true,
    unseen: false
  };
  const listeners = /* @__PURE__ */ new Set();
  let scroller;
  let ours = null;
  let lastTop = 0;
  let lastHeight = 0;
  let anchor = null;
  let pinned;
  const threshold = () => options.threshold ?? 24;
  const distance = (el) => el.scrollHeight - el.clientHeight - el.scrollTop;
  function set(next) {
    const merged = { ...state, ...next };
    if (merged.atBottom) {
      merged.unseen = false;
    }
    if (merged.following === state.following && merged.atBottom === state.atBottom && merged.unseen === state.unseen) {
      return;
    }
    state = merged;
    options.onChange?.(state);
    for (const listener of [...listeners]) {
      listener();
    }
  }
  const rowsOf = (el) => {
    let parent = el;
    while (parent.children.length === 1 && parent.children[0].children.length) {
      parent = parent.children[0];
    }
    return parent;
  };
  const offset = (el, row) => row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
  function pin(el) {
    pinned = void 0;
    if (state.following) {
      return;
    }
    const rows = rowsOf(el).children;
    const box = el.getBoundingClientRect();
    let found;
    let low = 0;
    let high = rows.length - 1;
    while (low <= high) {
      const middle = low + high >> 1;
      let probe = middle;
      while (probe <= high && !rows[probe].getClientRects().length) {
        probe++;
      }
      if (probe > high) {
        high = middle - 1;
        continue;
      }
      const rect = rows[probe].getBoundingClientRect();
      if (rect.bottom <= box.top) {
        low = probe + 1;
      } else {
        found = { row: rows[probe], rect };
        high = middle - 1;
      }
    }
    if (found && found.rect.top < box.bottom) {
      pinned = {
        row: found.row,
        top: found.rect.top - box.top + el.scrollTop
      };
    }
  }
  function toEnd(el, behavior) {
    const top = el.scrollHeight - el.clientHeight;
    ours = Math.max(0, Math.round(top));
    if (behavior === "smooth") {
      el.scrollTo({ top, behavior });
    } else {
      el.scrollTop = top;
    }
  }
  function resized() {
    const el = scroller;
    if (!el) {
      return;
    }
    let unseen = false;
    if (anchor !== null && el.scrollHeight !== lastHeight) {
      ours = Math.round(el.scrollHeight - el.clientHeight - anchor);
      el.scrollTop = ours;
      anchor = null;
    } else if (state.following) {
      toEnd(el);
    } else {
      const moved = pinned && el.contains(pinned.row) ? offset(el, pinned.row) - pinned.top : 0;
      if (Math.abs(moved) >= 1) {
        const clamped = el.scrollTop < lastTop && distance(el) < 1;
        ours = Math.round((clamped ? lastTop : el.scrollTop) + moved);
        el.scrollTop = ours;
      }
      unseen = el.scrollHeight - moved > lastHeight;
    }
    lastHeight = el.scrollHeight;
    lastTop = el.scrollTop;
    pin(el);
    set({ atBottom: distance(el) <= threshold(), ...unseen && { unseen } });
  }
  function scrolled() {
    const el = scroller;
    if (!el) {
      return;
    }
    const top = el.scrollTop;
    const atBottom = distance(el) <= threshold();
    const mine = ours !== null && Math.abs(top - ours) <= 1;
    if (mine) {
      if (atBottom) {
        ours = null;
      }
    } else if (top < lastTop - 1 && !atBottom) {
      set({ following: false });
    } else if (atBottom) {
      set({ following: true });
    }
    lastTop = top;
    set({ atBottom });
    pin(el);
  }
  const api = {
    /** Where the log stands now. Same object until something changes. */
    get: () => state,
    /** Calls `listener` whenever `get()` changes, until the returned function runs. */
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /**
     * Follows `el`'s end, watching its children's size, until the returned
     * function runs. Turns the browser's own scroll anchoring off on it, which
     * would fight the following.
     */
    connect(el) {
      scroller = el;
      el.style.setProperty("overflow-anchor", "none");
      const view = el.ownerDocument.defaultView;
      const sizes = view?.ResizeObserver ? new view.ResizeObserver(resized) : void 0;
      const watch = () => {
        sizes?.disconnect();
        sizes?.observe(el);
        for (const child of el.children) {
          sizes?.observe(child);
        }
      };
      watch();
      const children = view?.MutationObserver ? new view.MutationObserver(() => {
        watch();
        observeRows();
        resized();
      }) : void 0;
      const observeRows = () => {
        children?.disconnect();
        for (let parent = el; ; parent = parent.children[0]) {
          children?.observe(parent, { childList: true });
          if (parent.children.length !== 1) {
            break;
          }
        }
      };
      observeRows();
      const intent = (event) => {
        const up = event.type === "wheel" ? event.deltaY < 0 : event.type === "keydown" ? ["ArrowUp", "PageUp", "Home"].includes(
          event.key
        ) && !event.defaultPrevented && !isEditing(event.target) : true;
        if (up && el.scrollHeight > el.clientHeight) {
          ours = null;
          if (event.type !== "touchmove") {
            set({ following: false });
          }
        }
      };
      el.addEventListener("scroll", scrolled, { passive: true });
      el.addEventListener("wheel", intent, { passive: true });
      el.addEventListener("touchmove", intent, { passive: true });
      el.addEventListener("keydown", intent);
      lastHeight = el.scrollHeight;
      if (state.following) {
        toEnd(el);
      }
      lastTop = el.scrollTop;
      return () => {
        sizes?.disconnect();
        children?.disconnect();
        el.removeEventListener("scroll", scrolled);
        el.removeEventListener("wheel", intent);
        el.removeEventListener("touchmove", intent);
        el.removeEventListener("keydown", intent);
        if (scroller === el) {
          scroller = void 0;
          pinned = void 0;
        }
      };
    },
    /** Scrolls to the end and follows again. */
    scrollToBottom({ behavior } = {}) {
      set({ following: true });
      if (scroller) {
        toEnd(scroller, behavior);
      }
    },
    /** Stops following, as if the reader scrolled up. */
    release() {
      set({ following: false });
      if (scroller) {
        pin(scroller);
      }
    },
    /**
     * Keeps the distance from the end through the next growth. Rows added
     * above keep their place without it; call it right before adding content
     * whose rows it can't track, like one block that grows at its top.
     */
    prepend() {
      if (scroller) {
        anchor = lastHeight - scroller.clientHeight - scroller.scrollTop;
      }
    }
  };
  return api;
}
export {
  createStickToBottom
};
