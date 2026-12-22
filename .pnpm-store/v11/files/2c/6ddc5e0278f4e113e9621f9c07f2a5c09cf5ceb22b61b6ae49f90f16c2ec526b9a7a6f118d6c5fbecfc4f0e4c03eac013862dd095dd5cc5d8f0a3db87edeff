import { type AsyncOptionsStatus } from "./async-options.js";
import { type ListData, type ListFilter, type Listbox } from "./listbox.js";
import { type Listing } from "./listbox-listing.js";
import { type FieldName } from "./field-name.js";
import { type ListAnnouncement } from "./listbox-search.js";
import type { BaseSlotProps, PrimitiveContext } from "../kernel/primitive-types.js";
type AutocompleteCoreState = {
    open: boolean;
    highlighted: string | null;
    items: ListData<unknown> | undefined;
    status: AsyncOptionsStatus;
    mounts: number;
    settled: boolean;
    focusInList: boolean;
    groupLabels: readonly string[];
    fieldName: FieldName;
    listing: Listing;
};
/**
 * How typing narrows the list: `"contains"` and `"startsWith"` match the text
 * itself, `"fuzzy"` matches its letters in order and ranks the best first, a
 * function returns a score or a boolean, and `false` keeps everything.
 * @stable
 */
type SearchFilter<T = string> = ListFilter<T> | "fuzzy";
/** When the first match is highlighted: always, like a command palette; while typing; or never. */
type AutoHighlight = "always" | "typing" | false;
type HighlightCause<Reason extends string = string> = {
    reason: Reason | "list-navigation" | "item-hover" | "item-removed" | "imperative";
    event?: Event;
};
type AutocompleteCoreItem = {
    value: string;
    label?: string;
    keywords?: string[];
    disabled?: boolean;
    index?: number;
    group?: string;
};
declare function createAutocompleteCore<State extends AutocompleteCoreState, Reason extends string = string>(context: PrimitiveContext<{
    loop?: boolean;
    onLoadMore?: () => void;
    announcement?: (change: ListAnnouncement) => string | null | undefined;
}, State, string>, config: {
    query: () => string;
    items: () => ListData<unknown> | undefined;
    emptyItems: () => ListData<unknown> | undefined;
    filter: () => SearchFilter<unknown>;
    autoHighlight: () => AutoHighlight;
    highlight: (key: string | null, cause: HighlightCause<Reason> | null) => void;
    preferred?: (listbox: Listbox) => string | undefined;
    open?: (event: KeyboardEvent, edge: "first" | "last") => void;
    onHighlight?: (key: string | null, index: number, event?: Event) => void;
    container: () => HTMLElement | undefined;
    scrollRoot?: () => HTMLElement | undefined;
    settlesMount?: () => boolean;
}): {
    listbox: {
        entries: () => import("./listbox-engine.js").ListEntry[];
        visibleData: () => {
            data: ListData<unknown>;
            query: string;
            filter: unknown;
            rank: boolean;
            maxVisible: number | undefined;
            list: ListData<unknown>;
            flat: import("./listbox-engine.js").ListEntry[];
            keys?: Set<string>;
        } | undefined;
        dataItems: () => import("./listbox-engine.js").ListEntry[] | undefined;
        find: (key: string | null) => import("./listbox-engine.js").ListEntry | undefined;
        disabled: (entry: import("./listbox-engine.js").ListEntry) => boolean;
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
        search: (char: string, from: string | null) => import("./listbox-engine.js").ListEntry | undefined;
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
        listingInputs: () => (string | number | boolean | ListData<unknown, import("./listbox-engine.js").ListItem<unknown>> | ((item: import("./listbox-engine.js").ListItem<unknown>, query: string) => boolean | number) | undefined)[];
        selectable(group?: string): string[];
        count(): number;
        groupMatches(group: string): boolean;
        element: (key: string) => HTMLElement | undefined;
        labelsVersion: () => number;
        remember(key: string, label: string, value: unknown, keywords?: string[]): void;
    };
    itemProps: (key: string) => AutocompleteCoreItem | undefined;
    settledHighlight: (fresh: boolean) => string | null;
    settle: (fresh: boolean, why: HighlightCause<Reason> | null) => void;
    navigate: (event: KeyboardEvent) => boolean;
    loadMore: {
        reached: () => void;
        bind: (el: HTMLElement) => () => void;
    };
    matchQuery: () => string;
    matchMode: () => "startsWith" | "contains" | "fuzzy" | undefined;
    cause(reason: HighlightCause<Reason>["reason"], event?: Event): void;
    settleFor(next: string): void;
    hover(key: string, event: PointerEvent): void;
    isEmpty: (state: State) => boolean;
    itemCount: () => number;
    filterQuery: () => string;
    activeDescendant(state: State): string | undefined;
};
type AutocompleteCore = ReturnType<typeof createAutocompleteCore>;
type CoreApi = {
    internal: Pick<AutocompleteCore, "listbox" | "itemProps" | "hover"> & {
        activeDescendant: (state: never) => string | undefined;
        text: (state: never) => string;
        typed: (el: HTMLInputElement, event?: Event) => void;
        onCompositionEnd: (el: HTMLInputElement, event: Event) => void;
        onInputKeyDown: (event: KeyboardEvent) => void;
        press: (key: string, event?: Event) => void;
    };
};
declare function fieldPart<State extends AutocompleteCoreState, Api extends CoreApi>(): {
    role: "combobox";
    focus: "native";
    keys: readonly ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "ctrl+n", "ctrl+p"];
    attrs: (state: State, { id, api }: {
        id: string;
        key: string;
        props: BaseSlotProps;
        api: Api;
    }) => {
        id: string;
        value: string;
        autocomplete: string;
        autocapitalize: string;
        spellcheck: string;
        "aria-expanded": string;
    };
    live: {
        read: (state: State, part: {
            id: string;
            key: string;
            props: BaseSlotProps;
            api: Api;
        }) => import("../../index.js").Attrs;
        attach(part: import("../../index.js").Part<State, Api, BaseSlotProps>, el: HTMLElement): () => void;
    };
    on: {
        input: (event: Event, { api, el }: {
            el: HTMLElement | undefined;
            id: string;
            key: string;
            props: BaseSlotProps;
            store: import("../../index.js").Store<State>;
            api: Api;
        }) => void;
        compositionend: (event: CompositionEvent, { api, el }: {
            el: HTMLElement | undefined;
            id: string;
            key: string;
            props: BaseSlotProps;
            store: import("../../index.js").Store<State>;
            api: Api;
        }) => void;
        keydown: (event: KeyboardEvent, { api }: {
            el: HTMLElement | undefined;
            id: string;
            key: string;
            props: BaseSlotProps;
            store: import("../../index.js").Store<State>;
            api: Api;
        }) => void;
    };
    bind(el: HTMLElement, { api, id, store }: import("../../index.js").Part<State, Api, BaseSlotProps>): () => void;
};
declare function optionPart<State extends AutocompleteCoreState, Api extends CoreApi>(): {
    props: {
        value: "string";
        label: "string";
        keywords: "list";
        disabled: "boolean";
        index: "number";
        group: {
            kind: "string";
            from: string;
        };
    };
    role: "option";
    focus: "active-descendant";
    attrs: (state: State, { id, key, props, api }: {
        id: string;
        key: string;
        props: AutocompleteCoreItem & BaseSlotProps;
        api: Api;
    }) => {
        hidden: string | undefined;
        "data-disabled": string | undefined;
        "aria-posinset"?: undefined;
        "aria-setsize"?: undefined;
        id: string;
        tabindex: string | undefined;
        "aria-disabled": string | undefined;
        "aria-selected": undefined;
    } | {
        hidden: string | undefined;
        "data-disabled": string | undefined;
        "aria-posinset": string;
        "aria-setsize": string;
        id: string;
        tabindex: string | undefined;
        "aria-disabled": string | undefined;
        "aria-selected": undefined;
    };
    direct: {
        names: readonly string[];
        attach: (part: import("../../index.js").Part, el: HTMLElement) => () => void;
    };
    live: {
        read: (state: State, part: {
            id: string;
            key: string;
            props: AutocompleteCoreItem & BaseSlotProps;
            api: Api;
        }) => import("../../index.js").Attrs;
        attach(part: import("../../index.js").Part<State, Api, AutocompleteCoreItem & BaseSlotProps>, el: HTMLElement): () => void;
    };
    on: {
        pointermove: (event: PointerEvent, { api, key }: {
            el: HTMLElement | undefined;
            id: string;
            key: string;
            props: AutocompleteCoreItem & BaseSlotProps;
            store: import("../../index.js").Store<State>;
            api: Api;
        }) => void;
        pointerdown: typeof import("../focus/index.js").holdFocus;
        mousedown: typeof import("../focus/index.js").holdFocus;
    };
    press: ({ api, key }: {
        el: HTMLElement | undefined;
        id: string;
        key: string;
        props: AutocompleteCoreItem & BaseSlotProps;
        store: import("../../index.js").Store<State>;
        api: Api;
    }, event: Event | undefined) => void;
    bind(el: HTMLElement, { api, key, props }: import("../../index.js").Part<State, Api, AutocompleteCoreItem & BaseSlotProps>): () => void;
};
export { type AutocompleteCore, type AutocompleteCoreItem, type AutocompleteCoreState, type AutoHighlight, createAutocompleteCore, fieldPart, type HighlightCause, optionPart, type SearchFilter, };
