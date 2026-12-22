import type { PopupState } from "../../foundation/popups/create-popup.js";
import type { TooltipApi } from "./tooltip.js";
type TooltipFeatureState = PopupState & {
    apple: boolean;
    shortcut: string | undefined;
};
declare const tooltipArrow: {
    slots: {
        arrow: import("../../index.js").SlotDefinition<TooltipFeatureState, TooltipApi, import("../../index.js").BaseSlotProps, NoInfer<import("../../index.js").PopupPartState>>;
    };
};
declare const tooltipShortcut: {
    slots: {
        shortcut: import("../../index.js").SlotDefinition<TooltipFeatureState, TooltipApi, NoInfer<{
            shortcut?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            text: string;
        }>>;
    };
};
export { tooltipArrow, tooltipShortcut };
