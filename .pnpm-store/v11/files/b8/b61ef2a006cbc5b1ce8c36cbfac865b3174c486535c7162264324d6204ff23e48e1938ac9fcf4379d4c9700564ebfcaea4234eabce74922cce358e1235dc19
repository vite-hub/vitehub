import type { Store } from "../kernel/store.js";
type DropReason = "drag" | "move-key";
declare function keepingFocus(item: () => HTMLElement | undefined, change: () => boolean): boolean;
declare function createDraftMove<State extends object, Draft extends {
    key: string;
    pointer: boolean;
}, Value>({ store, draft: draftKey, value: valueKey, shown, same, putDown, rebase, commit, say, element, step, onDestroy, }: {
    store: Store<State>;
    draft: keyof State & string;
    value: keyof State & string;
    shown: (draft: Draft) => Value;
    same: (a: Value, b: Value) => boolean;
    putDown: (draft: Draft) => Draft;
    rebase: (draft: Draft, value: Value, moved: boolean) => Draft | null;
    commit: (draft: Draft, details: {
        reason: DropReason;
        event?: Event;
    }) => boolean;
    say: (type: "drop" | "cancel", draft: Draft, shownValue: Value) => void;
    element: (key: string) => HTMLElement | undefined;
    step?: (commit: () => void) => void;
    onDestroy: (cleanup: () => void) => void;
}): {
    draft: () => Draft | null;
    latest: (now?: Value) => Value;
    setDraft: (next: Draft | null) => void;
    inStep: (write: () => void) => void;
    focusLater: (key: string) => void;
    cancelWhenFocusLeaves: (key: string) => void;
    drop: (reason: DropReason, event?: Event) => void;
    cancel: (refocus?: boolean) => void;
};
export { createDraftMove, keepingFocus };
