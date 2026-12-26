import { uiSdkIcons } from "../ui-sdk/icons.ts";
import { filledIcons, lucideStroke, type IconShapes } from "./icon-shapes.ts";

export interface DrawnIcon {
  attributes: Readonly<Record<string, string>>;
  shapes: IconShapes;
}

export function drawnIcon(name: string): DrawnIcon {
  const path = filledIcons.get(name);
  if (path) return { attributes: { fill: "currentColor" }, shapes: [["path", { d: path }]] };
  return { attributes: lucideStroke, shapes: uiSdkIcons[name] ?? [] };
}

export const commentIcons = {
  arrowLeft: "i-lucide-arrow-left",
  arrowUp: "i-mingcute-arrow-up-line",
  check: "i-lucide-check",
  close: "i-lucide-x",
  delete: "i-lucide-trash-2",
  edit: "i-lucide-pencil",
  file: "i-lucide-file",
  more: "i-lucide-ellipsis",
  plus: "i-mingcute-add-line",
  reopen: "i-lucide-rotate-ccw",
} as const;
