// src/components/toast/toaster.ts
import {
  createDetails
} from "../../foundation/kernel/details.js";
import { changeSource } from "../../foundation/kernel/input-source.js";
import {
  overlays as sharedOverlays
} from "../../page/overlays/overlays.js";
var ids = 0;
var orders = 0;
function isOptions(value) {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    return false;
  }
  return !("$$typeof" in value) && !("__v_isVNode" in value);
}
var internals = () => globalThis[/* @__PURE__ */ Symbol.for("ui-sdk.toaster-internals@1")] ??= /* @__PURE__ */ new WeakMap();
function toasterInternals(toaster) {
  const found = internals().get(toaster);
  if (!found) {
    throw new Error("Expected a toaster from createToaster().");
  }
  return found;
}
function createToaster({
  duration: defaultDuration = 5e3,
  overlays = sharedOverlays
} = {}) {
  let toasts = [];
  const listeners = /* @__PURE__ */ new Set();
  let placedRegions = 0;
  let mounted = false;
  const notify = () => listeners.forEach((listener) => listener());
  function resolve(input, extra) {
    const options = isOptions(input) ? input : { title: input };
    return { ...options, ...extra };
  }
  function complete(options, previous) {
    const type = options.type ?? previous?.type ?? "default";
    const typeChanged = !!previous && type !== previous.type;
    return {
      ...previous,
      ...options,
      id: options.id ?? previous?.id ?? `toast-${++ids}`,
      type,
      duration: options.duration ?? (typeChanged ? void 0 : previous?.duration) ?? (type === "loading" ? Infinity : defaultDuration),
      priority: options.priority ?? (typeChanged ? void 0 : previous?.priority) ?? (type === "error" ? "assertive" : "polite"),
      version: (previous?.version ?? 0) + 1,
      order: previous?.order ?? ++orders
    };
  }
  function add(options) {
    const existing = options.id ? toasts.find((toast3) => toast3.id === options.id) : void 0;
    if (existing) {
      update(existing.id, options);
      return existing.id;
    }
    const toast2 = complete(options);
    toasts = [toast2, ...toasts];
    if (!mounted && !placedRegions) {
      mounted = true;
      overlays.mount("toaster", { toaster }, () => placedRegions > 0);
    }
    notify();
    return toast2.id;
  }
  function update(id, options) {
    const index = toasts.findIndex((toast2) => toast2.id === id);
    if (index === -1) {
      return false;
    }
    const next = [...toasts];
    next[index] = complete({ ...resolve(options), id }, toasts[index]);
    toasts = next;
    notify();
    return true;
  }
  function close(id, reason, event) {
    const toast2 = toasts.find((item) => item.id === id);
    if (!toast2) {
      return false;
    }
    const details = createDetails(
      { reason, event },
      changeSource(reason, event)
    );
    toast2.onDismiss?.(details);
    if (details.canceled) {
      return false;
    }
    toasts = toasts.filter((item) => item !== toast2);
    notify();
    return true;
  }
  function toaster(message, options) {
    return add(resolve(message, options));
  }
  const typed = (type) => (message, options) => add({ ...resolve(message, options), type });
  const api = {
    /** Shows a success toast. Returns its id. */
    success: typed("success"),
    /** Shows an error toast, announced assertively. Returns its id. */
    error: typed("error"),
    /** Shows an informational toast. Returns its id. */
    info: typed("info"),
    /** Shows a warning toast. Returns its id. */
    warning: typed("warning"),
    /** Shows a loading toast, which stays until you update or dismiss it. Returns its id. */
    loading: typed("loading"),
    /**
     * Shows a loading toast for a Promise, then turns it into a success or an
     * error toast when it settles. A toast dismissed while loading stays closed.
     * Returns its id.
     */
    promise(promise, messages, options) {
      const id = add({ ...resolve(messages.loading, options), type: "loading" });
      const settle = (type, message, value) => {
        if (message === void 0) {
          return close(id, "imperative");
        }
        const result = typeof message === "function" ? message(value) : message;
        update(id, { ...resolve(result), type });
      };
      let running;
      try {
        running = typeof promise === "function" ? promise() : promise;
      } catch (error) {
        running = Promise.reject(error);
      }
      running.then(
        (value) => settle("success", messages.success, value),
        (error) => settle("error", messages.error, error)
      );
      return id;
    },
    update,
    /** Closes one toast by id, or every toast without one. */
    dismiss(id) {
      for (const toast2 of id === void 0 ? toasts : toasts.filter((item) => item.id === id)) {
        close(toast2.id, "imperative");
      }
    },
    /** The toasts in the queue, newest first. The same array until something changes. */
    toasts: () => toasts,
    /** Calls `listener` whenever a toast is added, updated or closed. Returns a function that stops it. */
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
  Object.assign(toaster, api);
  internals().set(toaster, {
    close,
    attachRegion(placed) {
      if (!placed) {
        return () => {
        };
      }
      placedRegions++;
      notify();
      let attached = true;
      return () => {
        if (!attached) {
          return;
        }
        attached = false;
        placedRegions--;
        notify();
      };
    },
    hasPlacedRegion: () => placedRegions > 0
  });
  return toaster;
}
var toast = globalThis[/* @__PURE__ */ Symbol.for("ui-sdk.toast@1")] ??= createToaster();
export {
  createToaster,
  toast,
  toasterInternals
};
