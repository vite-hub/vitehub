import type { AutocompleteChangeOptions, AutocompleteContentProps, AutocompleteItemProps, AutocompleteOptions, AutocompleteValueChangeReason } from "./autocomplete.js";
import { type AutocompleteCoreState, type HighlightCause } from "../../foundation/lists/autocomplete-core.js";
import { type PopupState } from "../../foundation/popups/create-popup.js";
import type { PrimitiveContext } from "../../foundation/kernel/primitive-types.js";
type AutocompleteState = PopupState & AutocompleteCoreState & {
    value: string;
    query: string;
    composingFrom: string | null;
    initial: string;
    listed: boolean;
    labeled: boolean;
    inline: boolean;
    disabled: boolean;
    formDisabled: boolean;
    readOnly: boolean;
    required: boolean;
    name: string | undefined;
    form: string | undefined;
    presentation: "popover" | "sheet";
};
declare function initialAutocompleteState(options: AutocompleteOptions): AutocompleteState;
declare function syncAutocompleteState(options: AutocompleteOptions): {
    value?: string | undefined;
    open?: boolean | undefined;
    initial?: string | undefined;
    items: import("./autocomplete.js").ListData<string> | undefined;
    status: import("../../foundation/lists/index.js").AsyncOptionsStatus;
    inline: boolean;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    name: string | undefined;
    form: string | undefined;
};
declare function autocompleteApiBody(context: PrimitiveContext<AutocompleteOptions, AutocompleteState, string>): {
    id: string;
    isOpen: () => boolean;
    setOpen: (open: boolean, options?: AutocompleteChangeOptions<import("./autocomplete.js").AutocompleteOpenChangeReason>) => boolean;
    open: (options?: AutocompleteChangeOptions<import("./autocomplete.js").AutocompleteOpenChangeReason> & {
        signal?: AbortSignal;
    }) => Promise<import("../../index.js").PopupResult<import("./autocomplete.js").AutocompleteOpenChangeReason, never>>;
    close: (options?: AutocompleteChangeOptions<import("./autocomplete.js").AutocompleteOpenChangeReason>) => boolean;
    toggle: (options?: AutocompleteChangeOptions<import("./autocomplete.js").AutocompleteOpenChangeReason>) => boolean;
    getValue: () => string;
    setValue: (value: string, { reason, event, }?: AutocompleteChangeOptions<AutocompleteValueChangeReason>) => boolean;
    clear: ({ reason, event, }?: AutocompleteChangeOptions<AutocompleteValueChangeReason>) => boolean;
    getHighlighted: () => string | null;
    highlight: (value: string | null) => boolean;
    focus: () => void | undefined;
    internal: {
        options: () => AutocompleteOptions;
        popup: {
            bind(el: HTMLElement, config?: import("../../foundation/popups/popup.js").AttachConfig): () => void;
            keydown: (event: KeyboardEvent) => void;
            triggerKeydown(event: KeyboardEvent): void;
            opening(by: import("../../foundation/popups/index.js").PopupOpener, event?: Event): void;
            opener: () => import("../../foundation/popups/index.js").PopupOpener;
            observe(listener: (open: boolean) => import("../../foundation/popups/popup.js").PopupClose<string, unknown> | undefined): void;
            requestClose: (reason: import("../../foundation/popups/index.js").PopupCloseReason, event?: Event) => void;
            returnFocus(mode: import("../../foundation/popups/popup.js").ReturnMode): void;
            initialFocus: (resolve?: (() => HTMLElement | null | undefined | void) | undefined, chosen?: (() => boolean) | undefined) => void;
            place: () => void | undefined;
            checkPlacement: () => void | undefined;
            updateModal: () => void | undefined;
            layer: () => import("../../foundation/platform/index.js").Layer | undefined;
            element: () => HTMLElement | undefined;
            mountedAs: (open: boolean) => boolean;
            backdrop(backdrop: HTMLElement): () => void;
        };
        presentation: {
            open: () => void;
            resolve: () => string;
            bind(el: HTMLElement, config: import("../../foundation/popups/index.js").SheetConfig): () => void;
        };
        show: (request?: import("../../index.js").PopupChangeOptions<string> & {
            payload?: unknown;
            anchor?: import("../../index.js").Anchor;
            signal?: AbortSignal;
        } & Partial<{}> & {
            by?: import("../../foundation/popups/index.js").PopupOpener;
            trigger?: string;
        }, openReason?: string | undefined) => Promise<import("../../index.js").PopupResult<string, string>>;
        hide: (request?: import("../../index.js").ChangeOptions<string> & {
            focus?: import("../../foundation/popups/popup.js").ReturnMode;
            returnValue?: string | undefined;
        }) => boolean;
        press: (key: string, event?: Event) => void;
        typed: (input: HTMLInputElement, event?: Event) => void;
        onCompositionEnd: (input: HTMLInputElement, event: Event) => void;
        onInputKeyDown: (event: KeyboardEvent) => void;
        ownsElement: (target: Node) => boolean;
        bindReset: (el: HTMLInputElement) => () => void;
        inputElement: () => HTMLInputElement | undefined;
        anchorElement: () => HTMLInputElement | undefined;
        contentElement: () => HTMLElement | undefined;
        touchPress: {
            start(event: PointerEvent): void;
            hold(leave: () => void): boolean;
            cancel: () => void;
        };
        arrowElement: () => HTMLElement | undefined;
        text: (state: AutocompleteState) => string;
        itemProps: (key: string) => AutocompleteItemMeta | undefined;
        setFormDisabled: (formDisabled: boolean) => void;
        initialFocus(): HTMLElement | undefined;
        onListKeyDown(event: KeyboardEvent): void;
        contentProps: (key?: string) => AutocompleteContentProps;
        listbox: {
            entries: () => import("../../foundation/lists/index.js").ListEntry[];
            visibleData: () => {
                data: import("./autocomplete.js").ListData<unknown>;
                query: string;
                filter: unknown;
                rank: boolean;
                maxVisible: number | undefined;
                list: import("./autocomplete.js").ListData<unknown>;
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
            listingInputs: () => (string | number | boolean | import("./autocomplete.js").ListData<unknown, import("./autocomplete.js").ListItem<unknown>> | ((item: import("./autocomplete.js").ListItem<unknown>, query: string) => boolean | number) | undefined)[];
            selectable(group?: string): string[];
            count(): number;
            groupMatches(group: string): boolean;
            element: (key: string) => HTMLElement | undefined;
            labelsVersion: () => number;
            remember(key: string, label: string, value: unknown, keywords?: string[]): void;
        };
        settledHighlight: (fresh: boolean) => string | null;
        settle: (fresh: boolean, why: HighlightCause<string> | null) => void;
        navigate: (event: KeyboardEvent) => boolean;
        loadMore: {
            reached: () => void;
            bind: (el: HTMLElement) => () => void;
        };
        matchQuery: () => string;
        matchMode: () => "startsWith" | "contains" | "fuzzy" | undefined;
        cause(reason: string, event?: Event): void;
        settleFor(next: string): void;
        hover(key: string, event: PointerEvent): void;
        isEmpty: (state: AutocompleteState) => boolean;
        itemCount: () => number;
        filterQuery: () => string;
        activeDescendant(state: AutocompleteState): string | undefined;
    };
};
declare const autocompleteApi: (...args: Parameters<typeof autocompleteApiBody>) => AutocompleteApi;
type AutocompleteItemMeta = AutocompleteItemProps & {
    group?: string;
};
/**
 * `autocomplete`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface AutocompleteApi extends ReturnType<typeof autocompleteApiBody> {
}
export { type AutocompleteApi, type AutocompleteItemMeta, autocompleteApi, type AutocompleteState, initialAutocompleteState, syncAutocompleteState, };
