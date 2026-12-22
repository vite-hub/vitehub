// src/page/agent/guard.ts
var guardedActions = /* @__PURE__ */ new WeakMap();
var looking;
var withLook = (ref, run) => {
  const outer = looking;
  looking = ref;
  try {
    return run();
  } finally {
    looking = outer;
  }
};
var isLooking = (ref) => looking === ref;
export {
  guardedActions,
  isLooking,
  withLook
};
