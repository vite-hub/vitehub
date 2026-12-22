import { holdFocus } from "../../foundation/focus/press-keeps-focus.js";
import { type ListItemTextProps } from "../../foundation/lists/listbox-search.js";
import type { SlotFactory } from "../../foundation/kernel/primitive-types.js";
import type { SelectArrowState, SelectClearProps, SelectClearState, SelectContentProps, SelectContentState, SelectInputState, SelectItemIndicatorProps, SelectItemIndicatorState, SelectItemProps, SelectItemState, SelectTriggerProps, SelectTriggerState, SelectValueProps, SelectValueState } from "./select.js";
import { type SelectApi, type SelectState } from "./select-api.js";
type ValueProps = SelectValueProps & {
    /** @internal Writes the label as text, for web components without their own content. */
    text?: boolean;
};
type ItemProps = SelectItemProps<unknown> & {
    /** @internal The group the item is in. */
    group?: string;
};
type IndicatorProps = SelectItemIndicatorProps & {
    /** @internal The key of the item the indicator is in. */
    item?: string;
};
type TriggerProps = Omit<SelectTriggerProps, "controller"> & {
    named?: boolean;
};
declare const selectSlots: (slot: SlotFactory<SelectState, SelectApi>) => {
    root: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, {}>;
    label: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, {}>;
    trigger: import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<SelectTriggerState>>;
    value: import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<ValueProps> & import("../../index.js").BaseSlotProps, NoInfer<SelectValueState>>;
    content: import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<SelectContentProps> & import("../../index.js").BaseSlotProps, NoInfer<SelectContentState>>;
    viewport: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, {}>;
    item: import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<SelectItemState>>;
    group: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, {}>;
    "group-label": import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<{
        group?: string;
    }> & import("../../index.js").BaseSlotProps, {}>;
    separator: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, {}>;
    "scroll-up-arrow": import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, {}>;
    "scroll-down-arrow": import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, {}>;
    "form-input": import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, {}>;
    "value-input": import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<{
        value: string;
    }> & import("../../index.js").BaseSlotProps, {}>;
};
declare const selectSearch: {
    slots: {
        list: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, NoInfer<SelectContentState>>;
        input: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, NoInfer<SelectInputState>>;
    };
    extend(api: SelectApi): void;
};
declare const selectItemText: {
    slots: {
        "item-text": import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<ListItemTextProps> & import("../../index.js").BaseSlotProps, NoInfer<import("../../renderer.js").ListItemTextState>>;
    };
};
declare const selectItemIndicator: {
    slots: {
        "item-indicator": import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<IndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<SelectItemIndicatorState>>;
    };
};
declare const selectEmpty: {
    slots: {
        empty: import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<{
            stash?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            loading: boolean;
            empty: boolean;
            query: string;
        }>>;
    };
};
declare const selectStatus: {
    slots: {
        status: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, NoInfer<{
            status: import("../../foundation/lists/index.js").AsyncOptionsStatus;
            loading: boolean;
            count: number;
        }>>;
    };
};
declare const selectClear: {
    slots: {
        clear: import("../../index.js").SlotDefinition<SelectState, SelectApi, NoInfer<SelectClearProps> & import("../../index.js").BaseSlotProps, NoInfer<SelectClearState>>;
    };
};
declare const selectArrow: {
    slots: {
        arrow: import("../../index.js").SlotDefinition<SelectState, SelectApi, import("../../index.js").BaseSlotProps, NoInfer<SelectArrowState>>;
    };
};
/** An option that selects every item that matches, in its group or in the whole list, with `multiple`. */
declare const selectSelectAll: {
    slots: {
        "select-all": {
            present: (state: SelectState) => boolean;
            state: (state: SelectState, { api, key }: {
                id: string;
                key: string;
                props: import("../../index.js").BaseSlotProps;
                api: SelectApi;
            }) => {
                checked: boolean;
                indeterminate: boolean;
                highlighted: boolean;
                disabled: boolean;
            };
            role: "option";
            focus: "roving" | "active-descendant";
            attrs: (state: SelectState, { id, api, key }: {
                id: string;
                key: string;
                props: import("../../index.js").BaseSlotProps;
                api: SelectApi;
            }) => {
                "data-checked": string | undefined;
                "data-unchecked": string | undefined;
                "data-indeterminate": string | undefined;
                id: string;
                tabindex: string | undefined;
                "aria-selected": string;
                "aria-checked": string;
                "aria-disabled": string | undefined;
                "data-disabled": string | undefined;
            };
            live: {
                read: (state: SelectState, part: {
                    id: string;
                    key: string;
                    props: import("../../index.js").BaseSlotProps;
                    api: SelectApi;
                }) => import("../../index.js").Attrs;
                attach(part: import("../../index.js").Part<SelectState, SelectApi, import("../../index.js").BaseSlotProps>, el: HTMLElement): () => void;
            };
            on: {
                pointermove: (event: PointerEvent, { api, key }: {
                    el: HTMLElement | undefined;
                    id: string;
                    key: string;
                    props: import("../../index.js").BaseSlotProps;
                    store: import("../../index.js").Store<SelectState>;
                    api: SelectApi;
                }) => void;
                pointerdown: typeof holdFocus;
                mousedown: typeof holdFocus;
            };
            press: ({ api, key }: {
                el: HTMLElement | undefined;
                id: string;
                key: string;
                props: import("../../index.js").BaseSlotProps;
                store: import("../../index.js").Store<SelectState>;
                api: SelectApi;
            }, event: Event | undefined) => void;
            bind: (el: HTMLElement, { api, key }: import("../../index.js").Part<SelectState, SelectApi, import("../../index.js").BaseSlotProps>) => () => void;
        };
    };
    extend(api: SelectApi): void;
};
/**
 * An icon inside an item, and the selected item's icon for the trigger. In a
 * function, since bundlers keep a spread argument even of a pure call.
 */
declare const selectItemIcons: {
    slots: {
        "item-icon": {
            props: {
                mirror: "boolean";
                id: "id";
                item: {
                    kind: "string";
                    from: string;
                };
            };
            state: (state: SelectState, { props }: {
                id: string;
                key: string;
                props: import("../../renderer.js").ItemIconProps & import("../../index.js").BaseSlotProps & {
                    item?: string;
                };
                api: SelectApi;
            }) => {
                mirror: boolean;
            };
            attrs: (state: SelectState, { props }: {
                id: string;
                key: string;
                props: import("../../renderer.js").ItemIconProps & import("../../index.js").BaseSlotProps & {
                    item?: string;
                };
                api: SelectApi;
            }) => {
                "aria-hidden": string;
                "data-mirror": string | undefined;
            };
            bind(el: HTMLElement, { api, props, id, store }: import("../../index.js").Part<SelectState, SelectApi, import("../../renderer.js").ItemIconProps & import("../../index.js").BaseSlotProps & {
                item?: string;
            }>): () => void;
        };
        "value-icon": {
            present: (state: SelectState, { api }: {
                id: string;
                key: string;
                props: import("../../index.js").BaseSlotProps;
                api: SelectApi;
            }) => boolean;
            attrs: () => {
                "aria-hidden": string;
            };
            bind(el: HTMLElement, { api, store }: import("../../index.js").Part<SelectState, SelectApi, import("../../index.js").BaseSlotProps>): () => void;
        };
    };
    extend(api: SelectApi): void;
};
export { selectArrow, selectClear, selectEmpty, selectItemIcons, selectItemIndicator, selectItemText, selectSearch, selectSelectAll, selectSlots, selectStatus, };
