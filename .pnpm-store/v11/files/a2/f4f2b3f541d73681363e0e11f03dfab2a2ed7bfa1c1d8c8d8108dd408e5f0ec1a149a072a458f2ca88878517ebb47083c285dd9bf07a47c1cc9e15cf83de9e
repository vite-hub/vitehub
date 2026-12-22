import type { ComboboxArrowState, ComboboxChipProps, ComboboxChipState, ComboboxChipsOverflowState, ComboboxClearProps, ComboboxClearState, ComboboxContentProps, ComboboxContentState, ComboboxCreateProps, ComboboxCreateState, ComboboxInputState, ComboboxItemIndicatorProps, ComboboxItemIndicatorState, ComboboxItemProps, ComboboxItemState, ComboboxValueProps, ComboboxValueState } from "./combobox.js";
import { type ComboboxApi, type ComboboxState } from "./combobox-api.js";
import { type ListItemTextProps } from "../../foundation/lists/listbox-search.js";
import type { SlotFactory } from "../../foundation/kernel/primitive-types.js";
type ItemProps = ComboboxItemProps<unknown> & {
    /** @internal The group the item is in. */
    group?: string;
};
type CreateProps = ComboboxCreateProps & {
    /** @internal Writes `Create “…”` as text, for web components without their own content. */
    text?: boolean;
};
type IndicatorProps = ComboboxItemIndicatorProps & {
    /** @internal The key of the item the indicator is in. */
    item?: string;
};
type ChipProps = ComboboxChipProps<unknown>;
type OverflowProps = {
    /** @internal Writes "+N more" as text, for web components without their own content. */
    text?: boolean;
};
declare const comboboxSlots: (slot: SlotFactory<ComboboxState, ComboboxApi>) => {
    root: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, {}>;
    label: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, {}>;
    input: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, NoInfer<ComboboxInputState>>;
    content: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<ComboboxContentProps> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxContentState>>;
    viewport: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, {}>;
    header: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, {}>;
    list: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, NoInfer<ComboboxContentState>>;
    item: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxItemState>>;
    group: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, {}>;
    "group-label": import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<{
        group?: string;
    }> & import("../../index.js").BaseSlotProps, {}>;
    separator: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, {}>;
    "form-input": import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, {}>;
    "value-input": import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<{
        value: string;
    }> & import("../../index.js").BaseSlotProps, {}>;
};
declare const comboboxTrigger: {
    slots: {
        trigger: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, NoInfer<ComboboxInputState>>;
    };
};
declare const comboboxItemText: {
    slots: {
        "item-text": import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<ListItemTextProps> & import("../../index.js").BaseSlotProps, NoInfer<import("../../renderer.js").ListItemTextState>>;
    };
};
declare const comboboxItemIndicator: {
    slots: {
        "item-indicator": import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<IndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxItemIndicatorState>>;
    };
};
declare const comboboxEmpty: {
    slots: {
        empty: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<{
            stash?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            loading: boolean;
            empty: boolean;
            query: string;
        }>>;
    };
};
declare const comboboxStatus: {
    slots: {
        status: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, NoInfer<{
            status: import("../../foundation/lists/index.js").AsyncOptionsStatus;
            loading: boolean;
            count: number;
        }>>;
    };
};
declare const comboboxClear: {
    slots: {
        clear: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<ComboboxClearProps> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxClearState>>;
    };
};
declare const comboboxValue: {
    slots: {
        value: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<ComboboxValueProps> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxValueState>>;
    };
};
declare const comboboxArrow: {
    slots: {
        arrow: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, NoInfer<ComboboxArrowState>>;
    };
};
/** An option that selects every item that matches, in its group or in the whole list, with `multiple`. */
declare const comboboxSelectAll: {
    slots: {
        "select-all": {
            present: (state: ComboboxState) => boolean;
            state: (state: ComboboxState, { api, key }: {
                id: string;
                key: string;
                props: import("../../index.js").BaseSlotProps;
                api: ComboboxApi;
            }) => {
                checked: boolean;
                indeterminate: boolean;
                highlighted: boolean;
                disabled: boolean;
            };
            role: "option";
            focus: "roving" | "active-descendant";
            attrs: (state: ComboboxState, { id, api, key }: {
                id: string;
                key: string;
                props: import("../../index.js").BaseSlotProps;
                api: ComboboxApi;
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
                read: (state: ComboboxState, part: {
                    id: string;
                    key: string;
                    props: import("../../index.js").BaseSlotProps;
                    api: ComboboxApi;
                }) => import("../../index.js").Attrs;
                attach(part: import("../../index.js").Part<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps>, el: HTMLElement): () => void;
            };
            on: {
                pointermove: (event: PointerEvent, { api, key }: {
                    el: HTMLElement | undefined;
                    id: string;
                    key: string;
                    props: import("../../index.js").BaseSlotProps;
                    store: import("../../index.js").Store<ComboboxState>;
                    api: ComboboxApi;
                }) => void;
                pointerdown: typeof import("../../foundation/focus/index.js").holdFocus;
                mousedown: typeof import("../../foundation/focus/index.js").holdFocus;
            };
            press: ({ api, key }: {
                el: HTMLElement | undefined;
                id: string;
                key: string;
                props: import("../../index.js").BaseSlotProps;
                store: import("../../index.js").Store<ComboboxState>;
                api: ComboboxApi;
            }, event: Event | undefined) => void;
            bind: (el: HTMLElement, { api, key }: import("../../index.js").Part<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps>) => () => void;
        };
    };
    extend(api: ComboboxApi): void;
};
/** An icon inside an item, and the selected item's icon next to the input. */
declare const comboboxItemIcons: {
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
            state: (state: ComboboxState, { props }: {
                id: string;
                key: string;
                props: import("../../renderer.js").ItemIconProps & import("../../index.js").BaseSlotProps & {
                    item?: string;
                };
                api: ComboboxApi;
            }) => {
                mirror: boolean;
            };
            attrs: (state: ComboboxState, { props }: {
                id: string;
                key: string;
                props: import("../../renderer.js").ItemIconProps & import("../../index.js").BaseSlotProps & {
                    item?: string;
                };
                api: ComboboxApi;
            }) => {
                "aria-hidden": string;
                "data-mirror": string | undefined;
            };
            bind(el: HTMLElement, { api, props, id, store }: import("../../index.js").Part<ComboboxState, ComboboxApi, import("../../renderer.js").ItemIconProps & import("../../index.js").BaseSlotProps & {
                item?: string;
            }>): () => void;
        };
        "value-icon": {
            present: (state: ComboboxState, { api }: {
                id: string;
                key: string;
                props: import("../../index.js").BaseSlotProps;
                api: ComboboxApi;
            }) => boolean;
            attrs: () => {
                "aria-hidden": string;
            };
            bind(el: HTMLElement, { api, store }: import("../../index.js").Part<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps>): () => void;
        };
    };
    extend(api: ComboboxApi): void;
};
/**
 * The `create` slot: an option that creates an item from the input's text. A
 * feature, so a combobox that never renders it ships none of its code.
 */
declare const comboboxCreate: {
    slots: {
        create: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<CreateProps> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxCreateState>>;
    };
    extend(api: ComboboxApi): void;
};
/**
 * The `chips` slots: the selected values as chips around the input. A feature,
 * so a combobox that never renders them ships none of their code.
 */
declare const comboboxChips: {
    slots: {
        chips: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, import("../../index.js").BaseSlotProps, {}>;
        chip: import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<ChipProps> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxChipState>>;
        "chip-remove": import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<Partial<ChipProps>> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxClearState>>;
        "chips-overflow": import("../../index.js").SlotDefinition<ComboboxState, ComboboxApi, NoInfer<OverflowProps> & import("../../index.js").BaseSlotProps, NoInfer<ComboboxChipsOverflowState>>;
    };
};
export { comboboxArrow, comboboxChips, comboboxClear, comboboxCreate, comboboxEmpty, comboboxItemIcons, comboboxItemIndicator, comboboxItemText, comboboxSelectAll, comboboxSlots, comboboxStatus, comboboxTrigger, comboboxValue, };
