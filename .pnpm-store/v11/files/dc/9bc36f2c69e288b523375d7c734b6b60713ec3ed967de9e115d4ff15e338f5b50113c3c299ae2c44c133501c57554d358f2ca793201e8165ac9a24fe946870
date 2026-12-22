import type { Layer } from "../platform/layers.js";
import type { Sheet } from "./sheet.js";
/** Open sheets by their popup layer, so a sheet opened from inside another stacks on it. */
declare const sheetLayers: WeakMap<Layer, () => Sheet | undefined>;
/** The sheet of the nearest layer above `layer` that has one. */
declare function parentSheet(layer: Layer): (() => Sheet | undefined) | undefined;
export { parentSheet, sheetLayers };
