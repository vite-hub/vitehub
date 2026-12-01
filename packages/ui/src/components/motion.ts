import type { Directive } from "vue";
import { ring } from "../motion/helpers/ring.ts";

export { MorphText, RollNumber, SwapIcon } from "../../registry/motion/index.ts";
export type { IconEnter, IconExit, MorphTextProps, MorphTextSlots, MotionRenderProps, RollNumberProps, RollNumberSlots, SwapIconProps, SwapIconSlots } from "../../registry/motion/index.ts";

/**
 * `v-ring="done"` rings the element once each time `done` becomes true, for a finished action such as saved or copied.
 * `createViteHubUI()` registers it as `v-ring`.
 */
export const vRing: Directive<HTMLElement, unknown> = {
  updated(element, binding) {
    if (binding.value && !binding.oldValue) ring(element);
  },
};
