import type { Part, SlotFactory } from "../kernel/primitive-types.js";
import type { Store } from "../kernel/store.js";
import { type ShortcutHandler, type ShortcutOptions } from "./shortcuts.js";
declare function adoptPlatform<State extends {
    apple: boolean;
}>(store: Store<State>): void;
declare function bindPartShortcut(keys: () => string | null | undefined, handler: ShortcutHandler, options: ShortcutOptions, onProps: (listener: () => void) => () => void, store?: Store<{
    apple: boolean;
}>): () => void;
declare function shortcutOf(context: {
    parts(): Iterable<Part>;
} | Part, slot: string, el: HTMLElement, { beside }?: {
    beside?: boolean | undefined;
}): string | undefined;
declare function shortcutSlot<State extends {
    apple: boolean;
}, Api>(slot: SlotFactory<State, Api>, inherited: (state: State, el?: HTMLElement, part?: Part<any, Api>) => string | undefined): import("../../index.js").SlotDefinition<State, Api, NoInfer<{
    /** The keys to show, like `"mod+s"`. By default, the shortcut of its trigger or component. */
    shortcut?: string;
}> & import("../../index.js").BaseSlotProps, NoInfer<{
    text: string;
}>>;
export { adoptPlatform, bindPartShortcut, shortcutOf, shortcutSlot };
