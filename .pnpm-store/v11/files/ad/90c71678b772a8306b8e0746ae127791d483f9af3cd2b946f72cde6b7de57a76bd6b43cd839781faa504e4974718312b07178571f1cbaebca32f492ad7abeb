// src/foundation/kernel/events.ts
function on(target, type, listener, options) {
  target.addEventListener(type, listener, options);
  return () => target.removeEventListener(type, listener, options);
}
var documentListeners = /* @__PURE__ */ new WeakMap();
function onDocument(doc, type, listener, capture = false) {
  let types = documentListeners.get(doc);
  if (!types) {
    documentListeners.set(doc, types = /* @__PURE__ */ new Map());
  }
  const key = capture ? `${type} capture` : type;
  let shared = types.get(key);
  if (!shared) {
    const listeners2 = /* @__PURE__ */ new Set();
    shared = {
      listeners: listeners2,
      // Like the browser's, a listener added while the event runs waits for
      // the next one, one removed is skipped, and one that throws stops none.
      dispatch: (event) => {
        for (const next of [...listeners2]) {
          if (listeners2.has(next)) {
            try {
              next(event);
            } catch (error) {
              if (typeof reportError === "function") {
                reportError(error);
              } else {
                setTimeout(() => {
                  throw error;
                });
              }
            }
          }
        }
      }
    };
    types.set(key, shared);
    doc.addEventListener(type, shared.dispatch, capture);
  }
  const { listeners, dispatch } = shared;
  const own = listener;
  listeners.add(own);
  return () => {
    listeners.delete(own);
    if (!listeners.size && types.get(key) === shared) {
      types.delete(key);
      doc.removeEventListener(type, dispatch, capture);
    }
  };
}
var selectEvent = () => new Event("select", { cancelable: true });
function isComposing(event) {
  const key = "nativeEvent" in event ? event.nativeEvent : event;
  return key.isComposing === true || key.keyCode === 229;
}
function isEditing(target) {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}
export {
  isComposing,
  isEditing,
  on,
  onDocument,
  selectEvent
};
