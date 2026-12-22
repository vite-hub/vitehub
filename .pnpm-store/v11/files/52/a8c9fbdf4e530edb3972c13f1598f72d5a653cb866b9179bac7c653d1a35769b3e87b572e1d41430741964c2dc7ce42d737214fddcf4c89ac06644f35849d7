import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
import { type RadioGroupStore } from "../radio/radio-api.js";
/**
 * Why a rating's value wants to change.
 * @experimental
 */
type RatingValueChangeReason = "item-press" | "list-navigation" | "reset" | "restore" | "imperative";
/**
 * Options for every write method on a controller.
 * @experimental
 */
type RatingChangeOptions = ChangeOptions<RatingValueChangeReason>;
/**
 * Picks and inspects a rating's value from outside it. Pass it as the `controller` option.
 * @experimental
 */
declare function createRatingController(): {
    /** The score, or `null` before anyone rates. */
    getValue: () => number | null;
    /** Sets the score, as a user would. Disabled and read-only ratings ignore it, and it returns false for a score no star has. */
    setValue: (value: number | null, details?: RatingChangeOptions) => boolean;
    /** Moves focus to the checked star, or the first one. */
    focus: () => void;
};
/**
 * A controller from `createRatingController()`. Pass it as the `controller` option.
 * @experimental
 */
type RatingController = ReturnType<typeof createRatingController>;
/**
 * The options `rating` takes. A component takes them as props on its root.
 * @experimental
 */
type RatingOptions = {
    /** The score. Pass it to control the rating. `null` means no score yet. */
    value?: number | null;
    /** The score at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: number | null;
    /** Runs when a user or a form reset wants to change the score. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: number | null, details: ChangeDetails<RatingValueChangeReason>) => void;
    /**
     * How many stars there are.
     * @defaultValue 5
     */
    max?: number;
    /**
     * The smallest change, as a fraction of a star: `0.5` makes half stars,
     * each half its own radio.
     * @defaultValue 1
     */
    step?: number;
    /** Lets a press on the checked star clear the score. */
    deselectable?: boolean;
    /** Disables every star: they can't be focused or changed, and the score isn't submitted. */
    disabled?: boolean;
    /** Shows the score as an image, named by `getValueLabel`, that can't be changed. Any score shows, like an average of 4.2. */
    readOnly?: boolean;
    /** Blocks form submission until there's a score, with the browser's own message. */
    required?: boolean;
    /** The name the score submits under. Without one, the rating submits nothing. */
    name?: string;
    /** The id of a form to belong to, when the rating isn't inside that form. */
    form?: string;
    /**
     * Whether arrow keys wrap from the last star to the first.
     * @defaultValue false
     */
    loop?: boolean;
    /**
     * Whether a pointer over the stars previews the score it would pick.
     * @defaultValue true
     */
    previewOnHover?: boolean;
    /**
     * Names a score, for each star's radio and for a read-only rating.
     * @defaultValue (value) => value === 1 ? "1 star" : `${value} stars`
     */
    getValueLabel?: (value: number, max: number) => string;
    /** Sets the score from anywhere. Create one with `createRatingController()`. */
    controller?: RatingController;
} & PrimitiveOptions;
/**
 * The props the `item` slot of `rating` takes.
 * @experimental
 */
type RatingItemProps = {
    /** Which star this is, from 1. */
    index: number;
};
/**
 * What `render` functions and state-based class names receive.
 * @experimental
 */
type RatingState = {
    /** The score, or `null` before anyone rates. */
    value: number | null;
    /** The score a pointer previews over the stars, or `null` while none does. */
    highlighted: number | null;
    /** Whether the rating is disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether the rating only shows its score. */
    readOnly: boolean;
    /** Whether a form won't submit until there's a score. */
    required: boolean;
};
/**
 * The state a star hands `render` functions and state-based class names.
 * @experimental
 */
type RatingItemState = {
    /** Which star this is, from 1. */
    index: number;
    /** How much of this star the shown score covers, from 0 to 1. Also `--rating-fill`. */
    fill: number;
    /** Whether the score ends in this star. */
    checked: boolean;
    /** Whether a pointer previews a score that reaches this star. */
    highlighted: boolean;
    /** Whether the rating is disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether the rating only shows its score. */
    readOnly: boolean;
};
/**
 * The scores of the radios inside star `index`, lowest first: one per star,
 * or one per part of it with a `step` below 1.
 * @experimental
 */
declare function ratingItemValues(index: number, step?: number): number[];
type RatingStore = RadioGroupStore & {
    max: number;
    getValueLabel: RatingOptions["getValueLabel"];
};
declare function ratingApiBody(context: PrimitiveContext<RatingOptions, RatingStore, string>): {
    getValue: () => number | null;
    setValue(value: number | null, details?: RatingChangeOptions): boolean;
    internal: {
        check: (key: string, details?: RatingChangeOptions) => boolean;
        highlight(key: string | null): void;
        max: () => number;
        previewOnHover: () => boolean;
        partsPerStar: () => number;
        values: (index: number) => number[];
        reset(): void;
        restore(saved: string): void;
        setFormDisabled(formDisabled: boolean): void;
        finishExit(key: string): void;
        roving: {
            bind(el: HTMLElement, part: import("../../index.js").RovingFocusItem<{
                value: string;
                disabled?: boolean;
            }>): () => void;
            tabIndex(state: RadioGroupStore, part: import("../../index.js").RovingFocusItem<{
                value: string;
                disabled?: boolean;
            }>): "0" | "-1";
            keydown(event: KeyboardEvent, el: HTMLElement): {
                key: string;
                from: string;
                shift: boolean;
            } | undefined;
            items: () => {
                key: string;
                props: {
                    value: string;
                    disabled?: boolean;
                };
                el: HTMLElement;
            }[];
            focus(itemKey?: string): void;
            remember(itemKey: string): void;
            check: () => void;
            stopFor: (preferred: (item: import("../../index.js").RovingFocusItem<{
                value: string;
                disabled?: boolean;
            }>) => boolean) => string | null | undefined;
        };
        bindItem(el: HTMLElement, part: import("../../index.js").Part): () => void;
        tabIndex(state: RadioGroupStore, item: {
            key: string;
            props: {
                value: string;
                disabled?: boolean;
            };
        }): "0" | "-1";
        group: () => HTMLElement | undefined;
        radio: (key: string) => HTMLElement | undefined;
        itemProps: (key: string) => {
            disabled?: boolean;
        };
        anchor: () => HTMLElement;
        onKeyDown(event: KeyboardEvent, el: HTMLElement, key: string): void;
    };
    id: string;
    isChanged: () => boolean;
    focus(): void;
    form: () => HTMLFormElement | null;
};
/**
 * `rating`'s api, which its slots and controller call. Adapters expose it as `api`.
 * @experimental
 */
interface RatingApi extends ReturnType<typeof ratingApiBody> {
}
declare const ratingPrimitive: ((initialOptions: {
    /** The score. Pass it to control the rating. `null` means no score yet. */
    value?: number | null;
    /** The score at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: number | null;
    /** Runs when a user or a form reset wants to change the score. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: number | null, details: ChangeDetails<RatingValueChangeReason>) => void;
    /**
     * How many stars there are.
     * @defaultValue 5
     */
    max?: number;
    /**
     * The smallest change, as a fraction of a star: `0.5` makes half stars,
     * each half its own radio.
     * @defaultValue 1
     */
    step?: number;
    /** Lets a press on the checked star clear the score. */
    deselectable?: boolean;
    /** Disables every star: they can't be focused or changed, and the score isn't submitted. */
    disabled?: boolean;
    /** Shows the score as an image, named by `getValueLabel`, that can't be changed. Any score shows, like an average of 4.2. */
    readOnly?: boolean;
    /** Blocks form submission until there's a score, with the browser's own message. */
    required?: boolean;
    /** The name the score submits under. Without one, the rating submits nothing. */
    name?: string;
    /** The id of a form to belong to, when the rating isn't inside that form. */
    form?: string;
    /**
     * Whether arrow keys wrap from the last star to the first.
     * @defaultValue false
     */
    loop?: boolean;
    /**
     * Whether a pointer over the stars previews the score it would pick.
     * @defaultValue true
     */
    previewOnHover?: boolean;
    /**
     * Names a score, for each star's radio and for a read-only rating.
     * @defaultValue (value) => value === 1 ? "1 star" : `${value} stars`
     */
    getValueLabel?: (value: number, max: number) => string;
    /** Sets the score from anywhere. Create one with `createRatingController()`. */
    controller?: RatingController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: RatingOptions;
        state: RatingStore;
        api: RatingApi;
        slots: {
            root: import("../../index.js").SlotDefinition<RatingStore, RatingApi, import("../../index.js").BaseSlotProps, NoInfer<RatingState>>;
            item: import("../../index.js").SlotDefinition<RatingStore, RatingApi, NoInfer<RatingItemProps> & import("../../index.js").BaseSlotProps, NoInfer<RatingItemState>>;
            radio: import("../../index.js").SlotDefinition<RadioGroupStore, RatingApi, NoInfer<{
                value: string;
                disabled?: boolean;
            }> & import("../../index.js").BaseSlotProps, NoInfer<import("../radio/radio.js").RadioState>>;
            input: import("../../index.js").SlotDefinition<RadioGroupStore, RatingApi, NoInfer<{
                value: string;
                disabled?: boolean;
            }> & import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => RatingStore;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: RatingApi;
    part: <S extends "radio" | "input" | "root" | "item">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<RatingStore, RatingApi, import("../../index.js").BaseSlotProps, NoInfer<RatingState>>;
        item: import("../../index.js").SlotDefinition<RatingStore, RatingApi, NoInfer<RatingItemProps> & import("../../index.js").BaseSlotProps, NoInfer<RatingItemState>>;
        radio: import("../../index.js").SlotDefinition<RadioGroupStore, RatingApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("../radio/radio.js").RadioState>>;
        input: import("../../index.js").SlotDefinition<RadioGroupStore, RatingApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<RatingStore, RatingApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<RatingStore, RatingApi, import("../../index.js").BaseSlotProps, NoInfer<RatingState>>;
        item: import("../../index.js").SlotDefinition<RatingStore, RatingApi, NoInfer<RatingItemProps> & import("../../index.js").BaseSlotProps, NoInfer<RatingItemState>>;
        radio: import("../../index.js").SlotDefinition<RadioGroupStore, RatingApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("../radio/radio.js").RadioState>>;
        input: import("../../index.js").SlotDefinition<RadioGroupStore, RatingApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<RatingApi>) => void;
    preview(next: {
        /** The score. Pass it to control the rating. `null` means no score yet. */
        value?: number | null;
        /** The score at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: number | null;
        /** Runs when a user or a form reset wants to change the score. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: (value: number | null, details: ChangeDetails<RatingValueChangeReason>) => void;
        /**
         * How many stars there are.
         * @defaultValue 5
         */
        max?: number;
        /**
         * The smallest change, as a fraction of a star: `0.5` makes half stars,
         * each half its own radio.
         * @defaultValue 1
         */
        step?: number;
        /** Lets a press on the checked star clear the score. */
        deselectable?: boolean;
        /** Disables every star: they can't be focused or changed, and the score isn't submitted. */
        disabled?: boolean;
        /** Shows the score as an image, named by `getValueLabel`, that can't be changed. Any score shows, like an average of 4.2. */
        readOnly?: boolean;
        /** Blocks form submission until there's a score, with the browser's own message. */
        required?: boolean;
        /** The name the score submits under. Without one, the rating submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the rating isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last star to the first.
         * @defaultValue false
         */
        loop?: boolean;
        /**
         * Whether a pointer over the stars previews the score it would pick.
         * @defaultValue true
         */
        previewOnHover?: boolean;
        /**
         * Names a score, for each star's radio and for a read-only rating.
         * @defaultValue (value) => value === 1 ? "1 star" : `${value} stars`
         */
        getValueLabel?: (value: number, max: number) => string;
        /** Sets the score from anywhere. Create one with `createRatingController()`. */
        controller?: RatingController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): RatingStore | undefined;
    readonly derives: boolean;
    view<T>(state: RatingStore, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The score. Pass it to control the rating. `null` means no score yet. */
        value?: number | null;
        /** The score at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: number | null;
        /** Runs when a user or a form reset wants to change the score. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: (value: number | null, details: ChangeDetails<RatingValueChangeReason>) => void;
        /**
         * How many stars there are.
         * @defaultValue 5
         */
        max?: number;
        /**
         * The smallest change, as a fraction of a star: `0.5` makes half stars,
         * each half its own radio.
         * @defaultValue 1
         */
        step?: number;
        /** Lets a press on the checked star clear the score. */
        deselectable?: boolean;
        /** Disables every star: they can't be focused or changed, and the score isn't submitted. */
        disabled?: boolean;
        /** Shows the score as an image, named by `getValueLabel`, that can't be changed. Any score shows, like an average of 4.2. */
        readOnly?: boolean;
        /** Blocks form submission until there's a score, with the browser's own message. */
        required?: boolean;
        /** The name the score submits under. Without one, the rating submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the rating isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last star to the first.
         * @defaultValue false
         */
        loop?: boolean;
        /**
         * Whether a pointer over the stars previews the score it would pick.
         * @defaultValue true
         */
        previewOnHover?: boolean;
        /**
         * Names a score, for each star's radio and for a read-only rating.
         * @defaultValue (value) => value === 1 ? "1 star" : `${value} stars`
         */
        getValueLabel?: (value: number, max: number) => string;
        /** Sets the score from anywhere. Create one with `createRatingController()`. */
        controller?: RatingController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** The score. Pass it to control the rating. `null` means no score yet. */
        value?: number | null;
        /** The score at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: number | null;
        /** Runs when a user or a form reset wants to change the score. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: (value: number | null, details: ChangeDetails<RatingValueChangeReason>) => void;
        /**
         * How many stars there are.
         * @defaultValue 5
         */
        max?: number;
        /**
         * The smallest change, as a fraction of a star: `0.5` makes half stars,
         * each half its own radio.
         * @defaultValue 1
         */
        step?: number;
        /** Lets a press on the checked star clear the score. */
        deselectable?: boolean;
        /** Disables every star: they can't be focused or changed, and the score isn't submitted. */
        disabled?: boolean;
        /** Shows the score as an image, named by `getValueLabel`, that can't be changed. Any score shows, like an average of 4.2. */
        readOnly?: boolean;
        /** Blocks form submission until there's a score, with the browser's own message. */
        required?: boolean;
        /** The name the score submits under. Without one, the rating submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the rating isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last star to the first.
         * @defaultValue false
         */
        loop?: boolean;
        /**
         * Whether a pointer over the stars previews the score it would pick.
         * @defaultValue true
         */
        previewOnHover?: boolean;
        /**
         * Names a score, for each star's radio and for a read-only rating.
         * @defaultValue (value) => value === 1 ? "1 star" : `${value} stars`
         */
        getValueLabel?: (value: number, max: number) => string;
        /** Sets the score from anywhere. Create one with `createRatingController()`. */
        controller?: RatingController;
    } & PrimitiveOptions & {
        id: string;
    }) => RatingStore;
    follow(current: () => {
        /** The score. Pass it to control the rating. `null` means no score yet. */
        value?: number | null;
        /** The score at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: number | null;
        /** Runs when a user or a form reset wants to change the score. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: (value: number | null, details: ChangeDetails<RatingValueChangeReason>) => void;
        /**
         * How many stars there are.
         * @defaultValue 5
         */
        max?: number;
        /**
         * The smallest change, as a fraction of a star: `0.5` makes half stars,
         * each half its own radio.
         * @defaultValue 1
         */
        step?: number;
        /** Lets a press on the checked star clear the score. */
        deselectable?: boolean;
        /** Disables every star: they can't be focused or changed, and the score isn't submitted. */
        disabled?: boolean;
        /** Shows the score as an image, named by `getValueLabel`, that can't be changed. Any score shows, like an average of 4.2. */
        readOnly?: boolean;
        /** Blocks form submission until there's a score, with the browser's own message. */
        required?: boolean;
        /** The name the score submits under. Without one, the rating submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the rating isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last star to the first.
         * @defaultValue false
         */
        loop?: boolean;
        /**
         * Whether a pointer over the stars previews the score it would pick.
         * @defaultValue true
         */
        previewOnHover?: boolean;
        /**
         * Names a score, for each star's radio and for a read-only rating.
         * @defaultValue (value) => value === 1 ? "1 star" : `${value} stars`
         */
        getValueLabel?: (value: number, max: number) => string;
        /** Sets the score from anywhere. Create one with `createRatingController()`. */
        controller?: RatingController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: RatingStore, before?: RatingOptions | undefined) => Partial<RatingStore> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<RatingStore, RatingApi, import("../../index.js").BaseSlotProps, NoInfer<RatingState>>;
        item: import("../../index.js").SlotDefinition<RatingStore, RatingApi, NoInfer<RatingItemProps> & import("../../index.js").BaseSlotProps, NoInfer<RatingItemState>>;
        radio: import("../../index.js").SlotDefinition<RadioGroupStore, RatingApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("../radio/radio.js").RadioState>>;
        input: import("../../index.js").SlotDefinition<RadioGroupStore, RatingApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `rating`.
 * @experimental
 */
interface RatingPrimitive extends Named<typeof ratingPrimitive> {
}
/**
 * The rating primitive, with the slots `root`, `item`, `radio`, `input`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @experimental
 */
declare const rating: RatingPrimitive;
export { createRatingController, rating, ratingItemValues, type RatingApi, type RatingChangeOptions, type RatingController, type RatingItemProps, type RatingItemState, type RatingOptions, type RatingPrimitive, type RatingState, type RatingValueChangeReason, };
