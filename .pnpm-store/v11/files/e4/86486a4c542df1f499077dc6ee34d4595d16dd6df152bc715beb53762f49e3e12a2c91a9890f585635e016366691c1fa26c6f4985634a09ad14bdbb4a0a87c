import { isDisabled } from "./form.js";
import type { ChangeDetails, ChangeOptions } from "../kernel/details.js";
import type { PrimitiveContext, SlotFactory } from "../kernel/primitive-types.js";
import { type ButtonElement } from "../platform/button.js";
/**
 * Checked, unchecked, or `"indeterminate"`, for a checkbox that stands for a partly checked group.
 * @stable
 */
type CheckedState = boolean | "indeterminate";
/**
 * Why a checkbox or switch wants to change.
 * @stable
 */
type CheckboxCheckedChangeReason = "press" | "reset" | "restore" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type CheckboxChangeOptions = ChangeOptions<CheckboxCheckedChangeReason>;
type Details = CheckboxChangeOptions;
type ToggleOptions<Checked> = {
    /** Whether it's checked. Pass it to control the checkbox. */
    checked?: Checked;
    /**
     * Whether it's checked at first, when uncontrolled. A form reset returns to it.
     * @defaultValue false
     */
    defaultChecked?: Checked;
    /** Runs when a user or a form reset wants to change it. `details.reason` says why, and `details.cancel()` stops it. */
    onCheckedChange?: (checked: Checked, details: ChangeDetails<CheckboxCheckedChangeReason>) => void;
    /** Disables it like a native control: it can't be focused or changed, and isn't submitted. */
    disabled?: boolean;
    /** Keeps it focusable and submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission until it's checked, with the browser's own message. */
    required?: boolean;
    /** The name it submits under. Without one, it submits nothing. */
    name?: string;
    /**
     * What it submits while checked.
     * @defaultValue "on"
     */
    value?: string;
    /** The id of a form to belong to, when it isn't inside that form. */
    form?: string;
};
declare function checkedAttribute(attribute: string | null): boolean | "indeterminate" | undefined;
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type CheckboxState = {
    /** Whether it's checked. False while indeterminate. */
    checked: boolean;
    /** Whether it's `"indeterminate"`, for a partly checked group. A press makes it checked. */
    indeterminate: boolean;
    /** Whether it's disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether it's read-only: it stays focusable and submitted, but presses don't change it. */
    readOnly: boolean;
    /** Whether a form won't submit until it's checked. Indeterminate doesn't count. */
    required: boolean;
};
type ToggleState = {
    checked: CheckedState;
    initial: CheckedState;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    name: string | undefined;
    value: string;
    form: string | undefined;
    formDisabled: boolean;
    element: ButtonElement;
};
type AnyOptions = ToggleOptions<CheckedState> | ToggleOptions<boolean>;
declare function toggleState(options: AnyOptions): ToggleState;
declare function syncToggle(options: AnyOptions): {
    checked?: CheckedState | undefined;
    initial?: CheckedState | undefined;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    name: string | undefined;
    value: string;
    form: string | undefined;
};
type ToggleOwner = {
    formOwner: () => HTMLFormElement | null;
};
type ToggleGroup<Owner extends ToggleOwner> = {
    owner: () => Owner | undefined;
    write: (owner: Owner, checked: CheckedState, details: {
        reason: CheckboxCheckedChangeReason;
        event?: Event;
    }) => boolean;
};
declare function toggleControl<Checked extends CheckedState, Owner extends ToggleOwner = ToggleOwner>({ store, element, options, }: Pick<PrimitiveContext<AnyOptions, ToggleState, string>, "store" | "element" | "options">, change: (key: "checked", value: CheckedState, details: {
    reason: CheckboxCheckedChangeReason;
    event?: Event;
}) => boolean, group?: ToggleGroup<Owner>): {
    getChecked: () => Checked;
    setChecked: (checked: Checked, details?: Details) => boolean;
    toggle(details?: Details): boolean;
    focus: () => void | undefined;
    form: () => HTMLFormElement | null | undefined;
    internal: {
        write: (checked: CheckedState) => boolean;
        restore(saved: string): void;
        reset(): void;
        setFormDisabled(formDisabled: boolean): void;
        setElement(el: HTMLElement): void;
        root: () => HTMLElement | undefined;
    };
};
type ToggleApi = Omit<ReturnType<typeof toggleControl>, "getChecked" | "setChecked">;
declare const switchState: (state: ToggleState) => {
    checked: boolean;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
};
declare const toggleDataAttrs: (state: ToggleState) => {
    "data-disabled": string | undefined;
    "data-readonly": string | undefined;
    "data-required": string | undefined;
    "data-checked": string | undefined;
    "data-unchecked": string | undefined;
    "data-indeterminate": string | undefined;
};
declare function toggleSlots<State extends ToggleState, Api extends ToggleApi, Public extends object>(role: "checkbox" | "switch", slot: SlotFactory<State, Api>, publicState: (state: State) => Public): {
    root: import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, NoInfer<Public>>;
    input: import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
};
export { type CheckboxChangeOptions, checkedAttribute, type CheckboxCheckedChangeReason, type CheckboxState, type CheckedState, isDisabled, switchState, syncToggle, toggleControl, toggleDataAttrs, type ToggleGroup, type ToggleOptions, toggleSlots, toggleState, type ToggleState, };
