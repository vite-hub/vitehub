// src/foundation/kernel/after-bind.ts
var pending = /* @__PURE__ */ new Set();
var scheduled = false;
function afterBind(write) {
  pending.add(write);
  if (!scheduled) {
    scheduled = true;
    queueMicrotask(runBindWrites);
  }
}
function runBindWrites() {
  scheduled = false;
  try {
    for (const write of pending) {
      pending.delete(write);
      write();
    }
  } finally {
    if (pending.size && !scheduled) {
      scheduled = true;
      queueMicrotask(runBindWrites);
    }
  }
}
export {
  afterBind,
  runBindWrites
};
