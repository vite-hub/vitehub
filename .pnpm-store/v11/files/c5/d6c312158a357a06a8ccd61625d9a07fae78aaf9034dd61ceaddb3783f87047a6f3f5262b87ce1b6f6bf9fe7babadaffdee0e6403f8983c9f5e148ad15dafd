// src/foundation/popups/sheet-layers.ts
var sheetLayers = /* @__PURE__ */ new WeakMap();
function parentSheet(layer) {
  for (let up = layer.parent; up; up = up.parent) {
    const sheet = sheetLayers.get(up);
    if (sheet) {
      return sheet;
    }
  }
}
export {
  parentSheet,
  sheetLayers
};
