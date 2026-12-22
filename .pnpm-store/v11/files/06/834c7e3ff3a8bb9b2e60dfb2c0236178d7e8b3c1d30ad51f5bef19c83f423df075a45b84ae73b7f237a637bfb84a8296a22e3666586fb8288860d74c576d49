// src/foundation/kernel/draft.ts
var lateValueWait = 1e3;
function settleDraft(store, value, before, clear) {
  if (value() !== before) {
    clear();
    return () => {
    };
  }
  const stop = () => {
    unsubscribe();
    clearTimeout(timer);
  };
  const done = () => {
    stop();
    clear();
  };
  const unsubscribe = store.subscribe(() => value() !== before && done());
  const timer = setTimeout(done, lateValueWait);
  return stop;
}
function createSettle({
  store,
  value,
  draft,
  setDraft,
  shown,
  same,
  putDown
}) {
  let resting = null;
  let stale;
  let earlier = [];
  let stopWaiting = () => {
  };
  const latest = (now = value()) => resting && (now === stale || earlier.some((earlierValue) => same(earlierValue, now))) ? shown(resting) : now;
  function wait(before) {
    stale = before;
    stopWaiting = settleDraft(store, value, before, () => {
      const now = value();
      const answered = earlier.findIndex(
        (earlierValue) => same(earlierValue, now)
      );
      if (now !== before && answered >= 0) {
        earlier = earlier.slice(answered + 1);
        return wait(now);
      }
      const dropped = resting;
      resting = null;
      earlier = [];
      if (draft() === dropped) {
        setDraft(null);
      }
    });
  }
  function settle(current, before) {
    stopWaiting();
    earlier = resting ? [...earlier, shown(resting)] : [];
    resting = putDown(current);
    setDraft(resting);
    wait(before);
  }
  return {
    settle,
    latest,
    resting: () => resting,
    stop: () => stopWaiting()
  };
}
export {
  createSettle,
  lateValueWait,
  settleDraft
};
