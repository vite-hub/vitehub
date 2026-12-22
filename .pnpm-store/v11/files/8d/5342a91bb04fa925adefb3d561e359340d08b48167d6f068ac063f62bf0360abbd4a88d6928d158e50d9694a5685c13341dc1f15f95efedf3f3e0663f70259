// src/foundation/platform/sides.ts
var isLogical = (side) => side === "start" || side === "end" || side === "inline-start" || side === "inline-end";
function physicalSide(side, rtl = false) {
  if (side === "start" || side === "inline-start") {
    return rtl ? "right" : "left";
  }
  if (side === "end" || side === "inline-end") {
    return rtl ? "left" : "right";
  }
  return side;
}
var opposite = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left"
};
export {
  isLogical,
  opposite,
  physicalSide
};
