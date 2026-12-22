// src/components/otp-input/otp-input-style.ts
import { css } from "../../foundation/kernel/inline-style.js";
var inputBase = {
  position: "absolute",
  inset: 0,
  height: "100%",
  margin: 0,
  padding: 0,
  border: 0,
  outline: "none",
  "box-shadow": "none",
  appearance: "none",
  background: "transparent",
  color: "transparent",
  "-webkit-text-fill-color": "transparent",
  "caret-color": "transparent",
  "font-size": "16px",
  "font-family": "monospace",
  "letter-spacing": "-0.5em"
};
var rootStyle = "position:relative";
var otpInputRule = `@layer ui-sdk{:where([data-slot="otp-input"]){${rootStyle}}:where([data-slot="otp-input-control"]){${css({ ...inputBase, width: "100%" })}}}`;
export {
  inputBase,
  otpInputRule,
  rootStyle
};
