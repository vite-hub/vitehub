import type { Component } from "vue";

export const engines: Record<string, Record<string, () => Promise<{ default: Component }>>> = {
  reka: import.meta.glob("./reka/*.vue"),
  "ui-sdk": import.meta.glob("./ui-sdk/*.vue"),
};
