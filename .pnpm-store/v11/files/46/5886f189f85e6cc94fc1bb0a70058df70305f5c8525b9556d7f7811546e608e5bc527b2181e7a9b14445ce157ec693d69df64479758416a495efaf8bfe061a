// src/foundation/kernel/item-key.ts
function itemKey(value, itemToValue) {
  if (value === null || value === void 0) {
    return "";
  }
  if (itemToValue) {
    return itemToValue(value);
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "object") {
    const own = value.value ?? value.id;
    if (own !== void 0 && own !== null && typeof own !== "object") {
      return String(own);
    }
  }
  return String(value);
}
export {
  itemKey
};
