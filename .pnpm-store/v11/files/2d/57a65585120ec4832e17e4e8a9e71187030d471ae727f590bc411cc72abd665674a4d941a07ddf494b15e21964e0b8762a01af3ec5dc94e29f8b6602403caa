import type { PrimitiveContext } from "../kernel/primitive-types.js";
import type { Store } from "../kernel/store.js";
type ComposingState = {
    composingFrom: string | null;
};
declare function composingInput(store: Store<ComposingState>, event: Event | undefined, filterText: () => string): boolean;
declare function endComposition<Options>(context: PrimitiveContext<Options, any, any>, store: Store<ComposingState>, key: string, value: string, event: Event): void;
export { composingInput, endComposition, type ComposingState };
