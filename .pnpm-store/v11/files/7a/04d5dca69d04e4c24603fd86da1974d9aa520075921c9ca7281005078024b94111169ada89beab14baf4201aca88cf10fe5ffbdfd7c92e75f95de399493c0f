import type { CommandChangeOptions, CommandData, CommandItemProps, CommandOptions, CommandPagesChangeReason, CommandQueryChangeReason, CommandValueChangeReason } from "./command.js";
import { type AutocompleteCoreState, type HighlightCause } from "../../foundation/lists/autocomplete-core.js";
import type { PrimitiveContext } from "../../foundation/kernel/primitive-types.js";
type CommandStore = Omit<AutocompleteCoreState, "items"> & {
    items: CommandData | undefined;
    value: string | null;
    query: string;
    composingFrom: string | null;
    pages: string[];
    queries: string[];
    pending: readonly string[];
    error: {
        key: string;
        reason: unknown;
    } | null;
    apple: boolean;
    listed: boolean | null;
};
type CommandItemMeta = CommandItemProps & {
    value: string;
    group?: string;
    inPage?: string | null;
    data?: boolean;
};
declare function initialCommandState(options: CommandOptions): CommandStore;
declare function syncCommandState(options: CommandOptions): {
    pages?: string[] | undefined;
    query?: string | undefined;
    value?: string | null | undefined;
    items: CommandData | undefined;
    status: import("../../foundation/lists/index.js").AsyncOptionsStatus;
};
declare const currentPage: (state: {
    pages: string[];
}) => string | null;
declare function commandApiBody(context: PrimitiveContext<CommandOptions, CommandStore, string>): {
    id: string;
    getValue: () => string | null;
    setValue: (value: string | null, { reason, event, }?: CommandChangeOptions<CommandValueChangeReason>) => boolean;
    getQuery: () => string;
    setQuery: (query: string, { reason, event, }?: CommandChangeOptions<CommandQueryChangeReason>) => boolean;
    getPages: () => string[];
    setPages(pages: string[], { reason, event, }?: CommandChangeOptions<CommandPagesChangeReason>): boolean;
    push: (page: string, { reason, event, }?: CommandChangeOptions<CommandPagesChangeReason>) => boolean;
    pop: ({ reason, event, }?: CommandChangeOptions<CommandPagesChangeReason>) => boolean;
    run(value?: string): void;
    focus: () => void | undefined;
    internal: {
        options: () => CommandOptions;
        itemProps: (key: string) => CommandItemMeta | undefined;
        run: (key: string, { event, reason, }: {
            event?: Event;
            reason?: "item-press" | "shortcut";
        }) => void;
        press: (key: string, event?: Event) => void;
        text: (state: CommandStore) => string;
        typed: (el: HTMLInputElement, event?: Event) => boolean;
        onCompositionEnd: (el: HTMLInputElement, event: Event) => void;
        onInputKeyDown: (event: KeyboardEvent) => void;
        onCurrentPage: (state: CommandStore, page: string | null | undefined) => boolean;
        shortcutOf: (el: HTMLElement) => string | undefined;
        bindDataShortcuts: (el: HTMLElement) => () => void;
        bindItemShortcut: (el: HTMLElement, key: string, onProps: (listener: () => void) => () => void) => () => void;
        syncPlatform: () => void;
        listbox: {
            entries: () => import("../../foundation/lists/index.js").ListEntry[];
            visibleData: () => {
                data: import("../../index.js").ListData<unknown>;
                query: string;
                filter: unknown;
                rank: boolean;
                maxVisible: number | undefined;
                list: import("../../index.js").ListData<unknown>;
                flat: import("../../foundation/lists/index.js").ListEntry[];
                keys?: Set<string>;
            } | undefined;
            dataItems: () => import("../../foundation/lists/index.js").ListEntry[] | undefined;
            find: (key: string | null) => import("../../foundation/lists/index.js").ListEntry | undefined;
            disabled: (entry: import("../../foundation/lists/index.js").ListEntry) => boolean;
            isItemDisabled: (key: string) => boolean;
            highlight: (key: string | null, { focus, event }?: {
                focus?: boolean;
                event?: Event;
            }) => void;
            move: (step: number | "first" | "last", event?: Event) => void;
            stepKey: (step: number | "first" | "last", { loop }?: {
                loop?: boolean | undefined;
            }) => string | undefined;
            firstEnabled: () => string | undefined;
            search: (char: string, from: string | null) => import("../../foundation/lists/index.js").ListEntry | undefined;
            register: (key: string, el: HTMLElement, meta: () => {
                value: unknown;
                label?: string;
                keywords?: string[];
                disabled?: boolean;
                group?: string;
                pinned?: boolean;
                index?: number;
            }) => () => void;
            typing: () => boolean;
            resetTyping: () => void;
            labelOf(key: string): string | undefined;
            valueOf(key: string): unknown;
            matches: (key: string, meta: {
                value: unknown;
                label?: string;
                keywords?: string[];
                disabled?: boolean;
                group?: string;
                pinned?: boolean;
                index?: number;
            }) => boolean;
            listing(more?: (key: string, value: unknown) => string, selectedKeys?: readonly string[], previous?: Readonly<Record<string, string>>): Record<string, string>;
            listingInputs: () => (string | number | boolean | import("../../index.js").ListData<unknown, import("../../index.js").ListItem<unknown>> | ((item: import("../../index.js").ListItem<unknown>, query: string) => boolean | number) | undefined)[];
            selectable(group?: string): string[];
            count(): number;
            groupMatches(group: string): boolean;
            element: (key: string) => HTMLElement | undefined;
            labelsVersion: () => number;
            remember(key: string, label: string, value: unknown, keywords?: string[]): void;
        };
        settledHighlight: (fresh: boolean) => string | null;
        settle: (fresh: boolean, why: HighlightCause<CommandValueChangeReason> | null) => void;
        navigate: (event: KeyboardEvent) => boolean;
        loadMore: {
            reached: () => void;
            bind: (el: HTMLElement) => () => void;
        };
        matchQuery: () => string;
        matchMode: () => "startsWith" | "contains" | "fuzzy" | undefined;
        cause(reason: CommandValueChangeReason, event?: Event): void;
        settleFor(next: string): void;
        hover(key: string, event: PointerEvent): void;
        isEmpty: (state: CommandStore) => boolean;
        itemCount: () => number;
        filterQuery: () => string;
        activeDescendant(state: CommandStore): string | undefined;
    };
};
declare const commandApi: (...args: Parameters<typeof commandApiBody>) => CommandApi;
/**
 * `command`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface CommandApi extends ReturnType<typeof commandApiBody> {
}
export { type CommandApi, type CommandItemMeta, commandApi, type CommandStore, currentPage, initialCommandState, syncCommandState, };
