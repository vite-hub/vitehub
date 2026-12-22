declare const lateValueWait = 1000;
/**
 * Clears a draft once the value it committed arrives, so a controlled value
 * never renders its old state between the drop and its new value. `before`
 * is the value from before the commit: an uncontrolled store has already
 * moved on, so `clear` runs now. A parent that passes the value back later,
 * after a save, keeps the draft until it does, and one that kept the old
 * value shows it again a second later. `clear` should check the draft is
 * still the one dropped, since another can start before the value arrives.
 * Returns a function that stops the wait without clearing, for a destroy.
 * @experimental
 */
declare function settleDraft(store: {
    subscribe: (listener: () => void) => () => void;
}, value: () => unknown, before: unknown, clear: () => void): () => void;
declare function createSettle<Draft, Value>({ store, value, draft, setDraft, shown, same, putDown, }: {
    store: {
        subscribe: (listener: () => void) => () => void;
    };
    value: () => Value;
    draft: () => Draft | null;
    setDraft: (draft: Draft | null) => void;
    shown: (draft: Draft) => Value;
    same: (a: Value, b: Value) => boolean;
    putDown: (draft: Draft) => Draft;
}): {
    settle: (current: Draft, before: Value) => void;
    latest: (now?: Value) => Value;
    resting: () => Draft | null;
    stop: () => void;
};
export { createSettle, lateValueWait, settleDraft };
