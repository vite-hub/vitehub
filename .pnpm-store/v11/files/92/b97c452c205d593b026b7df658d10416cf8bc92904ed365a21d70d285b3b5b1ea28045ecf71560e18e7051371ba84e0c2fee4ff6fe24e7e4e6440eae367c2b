// src/components/select/select-scroll-arrow.ts
var speed = 0.5;
function bindScrollArrow(el, by, scroller) {
  const win = el.ownerDocument.defaultView;
  let frame = 0;
  let last = 0;
  const stop = () => {
    win.cancelAnimationFrame(frame);
    frame = 0;
  };
  const update = () => {
    const room = by < 0 ? scroller.scrollTop : scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    const hidden = room < 1;
    if (el.hidden !== hidden) {
      el.hidden = hidden;
    }
    if (hidden) {
      stop();
    }
  };
  const step = (time) => {
    scroller.scrollTop += by * speed * (last ? time - last : 16);
    last = time;
    frame = win.requestAnimationFrame(step);
  };
  const start = (event) => {
    if (event.pointerType !== "touch" && !frame) {
      last = 0;
      frame = win.requestAnimationFrame(step);
    }
  };
  update();
  const resized = typeof ResizeObserver === "undefined" ? void 0 : new ResizeObserver(update);
  resized?.observe(scroller);
  const changed = new MutationObserver(update);
  changed.observe(scroller, {
    childList: true,
    subtree: true,
    attributeFilter: ["hidden"]
  });
  scroller.addEventListener("scroll", update, { passive: true });
  el.addEventListener("pointerenter", start);
  el.addEventListener("pointerleave", stop);
  return () => {
    stop();
    resized?.disconnect();
    changed.disconnect();
    scroller.removeEventListener("scroll", update);
    el.removeEventListener("pointerenter", start);
    el.removeEventListener("pointerleave", stop);
  };
}
function scrollArrowPart(by) {
  return {
    attrs: () => ({ "aria-hidden": "true" }),
    // The list may bind after an arrow placed before it.
    bind(el, { api }) {
      let stop;
      let bound = true;
      queueMicrotask(() => {
        const scroller = api.internal.scrollElement();
        if (bound && scroller) {
          stop = bindScrollArrow(el, by, scroller);
        }
      });
      return () => {
        bound = false;
        stop?.();
      };
    }
  };
}
export {
  scrollArrowPart
};
