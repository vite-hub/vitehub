// src/components/slider/slider-style.ts
import { css } from "../../foundation/kernel/inline-style.js";
var rangeInputStyle = css({
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  margin: 0,
  padding: 0,
  border: 0,
  opacity: 0,
  overflow: "hidden",
  "clip-path": "inset(50%)",
  "white-space": "nowrap"
});
var rangeInputRule = `@layer ui-sdk{:where([data-slot="slider-thumb"]){position:relative}:where([data-slot="slider-thumb-input"]){${rangeInputStyle}}}`;
export {
  rangeInputRule,
  rangeInputStyle
};
