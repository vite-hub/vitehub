// src/foundation/kernel/attrs.ts
function openAttrs(open) {
  return {
    "data-open": open ? "" : void 0,
    "data-closed": open ? void 0 : ""
  };
}
function checkedAttrs(checked) {
  return {
    "data-checked": checked === true ? "" : void 0,
    "data-unchecked": checked === false ? "" : void 0,
    "data-indeterminate": checked === "indeterminate" ? "" : void 0
  };
}
var unsafeIdPart = /[\s%]/;
function idPart(value) {
  return unsafeIdPart.test(value) ? value.replace(/[\s%]/g, encodeURIComponent) : value;
}
export {
  checkedAttrs,
  idPart,
  openAttrs
};
