// src/foundation/forms/field-root.ts
var roots = /* @__PURE__ */ new WeakSet();
var closed = /* @__PURE__ */ new WeakMap();
var finders = /* @__PURE__ */ new WeakMap();
function holdRoot(el) {
  roots.add(el);
  return () => roots.delete(el);
}
function fieldOf(el) {
  const slotted = el.closest('[data-slot="field"]');
  for (let node = el; node && node !== slotted; node = node.parentElement) {
    if (roots.has(node)) {
      return node;
    }
    const holds = closed.get(node);
    if (holds && ![...holds].some((lets) => lets(el))) {
      return null;
    }
  }
  return slotted;
}
function refind(el) {
  queueMicrotask(() => {
    const root = el.parentElement && fieldOf(el.parentElement);
    if (root) {
      finders.get(root)?.();
    }
  });
}
function closeToFields(el, lets = () => false) {
  const hold = (control) => lets(control);
  const holds = closed.get(el) ?? /* @__PURE__ */ new Set();
  closed.set(el, holds.add(hold));
  refind(el);
  return () => {
    holds.delete(hold);
    if (!holds.size && closed.get(el) === holds) {
      closed.delete(el);
    }
    refind(el);
  };
}
function onFieldClosed(root, find) {
  finders.set(root, find);
  return () => {
    if (finders.get(root) === find) {
      finders.delete(root);
    }
  };
}
export {
  closeToFields,
  fieldOf,
  holdRoot,
  onFieldClosed
};
