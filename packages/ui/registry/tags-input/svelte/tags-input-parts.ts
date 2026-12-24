import { createParts } from "@ui-sdk/svelte/primitive";
import { tagsInputPrimitive } from "../../../../kit/src/primitives/tags-input.ts";

export const tagsInputParts = createParts(tagsInputPrimitive, { root: "div", item: "span", "item-text": "span", "item-delete": "button", input: "input", "hidden-input": "input" });
