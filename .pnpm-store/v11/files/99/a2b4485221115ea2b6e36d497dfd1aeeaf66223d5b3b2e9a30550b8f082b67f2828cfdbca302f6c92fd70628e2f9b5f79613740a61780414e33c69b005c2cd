import { type ItemIconProps, type ItemIconState } from "../../foundation/lists/item-icon.js";
import type { SlotFactory } from "../../foundation/kernel/primitive-types.js";
import type { MenuArrowState, MenuCheckboxItemState, MenuContentState, MenuItemIndicatorState, MenuItemState, MenuRadioGroupState, MenuRadioItemState, MenuTriggerState } from "./menu.js";
import { type CheckboxProps, type ContentProps, type ContextTriggerProps, type IndicatorProps, type ItemProps, type MenuApi, type MenuState, type RadioGroupProps, type RadioProps, type TriggerProps } from "./menu-api.js";
declare const menuSlots: (slot: SlotFactory<MenuState, MenuApi>) => {
    trigger: import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<MenuTriggerState>>;
    content: import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<MenuContentState>>;
    viewport: import("../../index.js").SlotDefinition<MenuState, MenuApi, object & import("../../index.js").BaseSlotProps, {}>;
    item: import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<MenuItemState>>;
    group: import("../../index.js").SlotDefinition<MenuState, MenuApi, object & import("../../index.js").BaseSlotProps, {}>;
    "group-label": import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<{
        group: string;
    }> & import("../../index.js").BaseSlotProps, {}>;
    separator: import("../../index.js").SlotDefinition<MenuState, MenuApi, object & import("../../index.js").BaseSlotProps, {}>;
    shortcut: import("../../index.js").SlotDefinition<MenuState, MenuApi, object & import("../../index.js").BaseSlotProps, {}>;
};
/**
 * An area that opens the menu at the pointer on right-click or a long press,
 * or at itself with Shift+F10.
 */
declare const menuContextTrigger: {
    slots: {
        "context-trigger": import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<ContextTriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<MenuTriggerState>>;
    };
};
/** Checkbox and radio items, their radio groups and the check or dot inside them. */
declare const menuCheckable: {
    slots: {
        "checkbox-item": import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<CheckboxProps> & import("../../index.js").BaseSlotProps, NoInfer<MenuCheckboxItemState>>;
        "radio-group": import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<RadioGroupProps> & import("../../index.js").BaseSlotProps, NoInfer<MenuRadioGroupState>>;
        "radio-item": import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<RadioProps> & import("../../index.js").BaseSlotProps, NoInfer<MenuRadioItemState>>;
        "item-indicator": import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<IndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<MenuItemIndicatorState>>;
    };
};
/**
 * The `item-icon` slot: an icon inside any item or submenu trigger. A feature,
 * so a menu that never renders one ships none of its code.
 */
declare const menuItemIcons: {
    slots: {
        "item-icon": import("../../index.js").SlotDefinition<MenuState, MenuApi, NoInfer<ItemIconProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<ItemIconState>>;
    };
};
/**
 * The `arrow` slot: an arrow on the content's edge that points at the trigger.
 * A feature, so a menu that never renders one ships none of its code.
 */
declare const menuArrow: {
    slots: {
        arrow: import("../../index.js").SlotDefinition<MenuState, MenuApi, import("../../index.js").BaseSlotProps, NoInfer<MenuArrowState>>;
    };
};
export { menuArrow, menuCheckable, menuContextTrigger, menuItemIcons, menuSlots, };
