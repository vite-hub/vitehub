// src/foundation/kernel/derive.ts
var derivations = /* @__PURE__ */ new WeakMap();
function register(store, derivation) {
  let list = derivations.get(store);
  if (!list) {
    derivations.set(store, list = []);
  }
  list.push(derivation);
}
function deriveFromOptions(context, keys, derive) {
  register(context.store, {
    from: "options",
    keys,
    derive
  });
}
function deriveState(context, keys, derive, { live = true } = {}) {
  const { store } = context;
  register(store, {
    from: "state",
    keys,
    derive
  });
  store.subscribe((liveOnly) => {
    if (liveOnly && !live) {
      return;
    }
    const patch = derive(store.get());
    if (patch) {
      store.set(patch);
    }
  });
}
function withDerived(store, options, synced, state) {
  const list = derivations.get(store);
  if (!list) {
    return synced;
  }
  let result = synced ?? {};
  let copied = !synced;
  let hasKeys = !!synced;
  for (let index = 0; index < list.length; index++) {
    const derivation = list[index];
    if (!synced && derivation.from === "state") {
      continue;
    }
    const next = hasKeys ? { ...state, ...result } : state;
    const derived = derivation.from === "state" ? store.view(next, () => derivation.derive(next)) : derivation.derive(result, state, options);
    if (!derived && derivation.from === "options") {
      continue;
    }
    if (!copied) {
      result = { ...result };
      copied = true;
    }
    for (let keyIndex = 0; keyIndex < derivation.keys.length; keyIndex++) {
      const key = derivation.keys[keyIndex];
      if (derived && key in derived) {
        result[key] = derived[key];
        hasKeys = true;
      } else if (derivation.from === "state") {
        result[key] = next[key];
        hasKeys = true;
      }
    }
  }
  return hasKeys ? result : void 0;
}
var derives = (store) => derivations.has(store);
export {
  deriveFromOptions,
  deriveState,
  derives,
  withDerived
};
