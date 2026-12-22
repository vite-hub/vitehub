import type { RovingScope } from "../../foundation/focus/roving-scope.js";
import type { PrimitiveGeneric } from "../../foundation/kernel/primitive-types.js";
import type { SegmentedControlOptions } from "./segmented-control.js";
type SegmentedControlInternalOptions<T extends string = string> = SegmentedControlOptions<T> & {
    toolbar?: () => RovingScope | undefined;
};
interface SegmentedControlGeneric extends PrimitiveGeneric {
    T: string;
    options: SegmentedControlInternalOptions<this["T"] & string>;
}
export type { SegmentedControlGeneric, SegmentedControlInternalOptions };
