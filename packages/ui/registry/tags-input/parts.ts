import { createParts, type Parts } from "@ui-sdk/vue/primitive";

import { tagsInputPrimitive, type TagsInputPrimitive } from "../../../kit/src/primitives/tags-input.ts";

type TagsInputTags = {
  root: "div";
  item: "span";
  "item-text": "span";
  "item-delete": "button";
  input: "input";
  clear: "button";
  "hidden-input": "input";
};

export const tagsInputParts: Parts<TagsInputPrimitive, TagsInputTags> = createParts(tagsInputPrimitive, {
  root: "div",
  item: "span",
  "item-text": "span",
  "item-delete": "button",
  input: "input",
  clear: "button",
  "hidden-input": "input",
});
