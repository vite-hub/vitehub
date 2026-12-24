import type { VNode } from "vue";
import type { MorphTextSlots as MorphTextSlotsOf, MotionListSlots as MotionListSlotsOf, MotionRenderProps as MotionRenderPropsOf, RollNumberSlots as RollNumberSlotsOf } from "./types.ts";

export { default as MorphText } from "./MorphText.vue";
export { default as MotionList } from "./MotionList.vue";
export { default as RollNumber } from "./RollNumber.vue";
export { default as SwapIcon } from "./SwapIcon.vue";
export type { IconEnter, IconExit, MorphTextProps, MotionListProps, RollNumberProps, SwapIconProps, SwapIconSlots } from "./types.ts";
export type MotionRenderProps = MotionRenderPropsOf<VNode>;
export type MorphTextSlots = MorphTextSlotsOf<VNode>;
export type RollNumberSlots = RollNumberSlotsOf<VNode>;
export type MotionListSlots = MotionListSlotsOf<VNode>;
