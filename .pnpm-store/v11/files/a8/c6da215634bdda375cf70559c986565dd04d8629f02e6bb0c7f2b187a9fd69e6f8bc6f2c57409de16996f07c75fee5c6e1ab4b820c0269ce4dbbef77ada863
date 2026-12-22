/** Marks a copy of a list whose items changed in place, so it never counts as the same value. */
declare function markChangedInPlace<List extends readonly unknown[]>(list: List): List;
/**
 * Arrays with the same items count as the same value, so a controlled list
 * passed as a new array every render doesn't render again.
 */
declare function sameValue(a: unknown, b: unknown): boolean;
declare const isPlainObject: (value: unknown) => value is Record<string, unknown>;
/**
 * Whether two slot states, or values in them, hold the same values. Arrays
 * and plain objects compare by their contents, so a slot's `state` that
 * builds `{ x }` or `[{ x }]` on every read doesn't render again. Other
 * objects, like dates, maps and elements, compare by identity.
 */
declare function sameSlotState(a: unknown, b: unknown): boolean;
/**
 * What a store's listener hears: whether the change touched only live keys,
 * which adapters that write attributes can skip, since the core writes live
 * ones, whether it only handed over keys a framework already delivers, through
 * `follow`, which a framework's parts can skip, and the keys it changed.
 * @experimental
 */
type Listener = (liveOnly: boolean, delivered: boolean, changed: readonly string[]) => void;
type Fanout = (changed: readonly PropertyKey[], previous: object, liveOnly: boolean, delivered: boolean) => void;
/**
 * A primitive's state container. `set` merges a partial and notifies only when
 * a value changed (`sameValue`). Keys in `live` change without re-rendering
 * parts that don't read them. `definePrimitive` makes one per instance.
 */
declare function createStore<State extends object>(initial: State, live: readonly (keyof State)[]): {
    get(): State;
    set(patch: Partial<State>, delivered?: boolean): void;
    subscribe(listener: Listener): () => void;
    setFanout(next: Fanout): void;
    follow(read: (state: State) => Partial<State> | undefined): void;
    view<T>(next: State, read: () => T): T;
};
/**
 * Runs `listener` after the component's own listeners on every change that
 * touches a key `skip` doesn't have, like a part with no `selects`, which
 * skips none, or a slot's `selects`, which skips the keys it lists.
 * Listeners that pass the same object are passed over as one.
 */
declare function subscribeSkipping<State extends object>(store: Store<State>, skip: {
    [Key in keyof State]?: unknown;
}, listener: Listener): () => void;
/** The state a store holds, without what `follow` delivers ahead of `set`. */
declare const heldState: <State extends object>(store: Store<State>) => State;
/**
 * How many changes a store made other than what `follow` delivered, for a
 * renderer to tell whether anything changed since it last read.
 */
declare const writes: (store: object) => number;
/** How many changes a store made that can change what renders: all but those to live keys alone. */
declare const renders: (store: object) => number;
/**
 * Lets `owner`, like the instance a store belongs to, stand for the store in
 * `heldState`, `writes`, `renders` and `touch`.
 */
declare const standFor: (owner: object, store: object) => void;
/**
 * Tells everyone who hears a store that something parts render besides its
 * state changed, like an id an author wrote on an element other parts point
 * at. They hear a change of no keys, which reaches every part, narrowed or not.
 */
declare const touch: (store: object) => void;
/**
 * A store from `createStore`: `get()`, `set(partial)` and `subscribe(listener)`.
 * @stable
 */
type Store<State extends object> = ReturnType<typeof createStore<State>>;
declare function setFromGroup<State extends object>(store: Store<State>, patch: Partial<State>): void;
export { createStore, heldState, isPlainObject, type Listener, markChangedInPlace, renders, sameSlotState, sameValue, setFromGroup, standFor, type Store, subscribeSkipping, touch, writes, };
