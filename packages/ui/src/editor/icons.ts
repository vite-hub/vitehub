import { filledIcons, type IconShapes, lucideStroke } from "../internal/icon-shapes.ts";
import { uiSdkIcons } from "../ui-sdk/icons.ts";

/** What an icon of the editor draws: the paint of its `<svg>` and the shapes inside it. */
export interface DrawnEditorIcon { paint: Readonly<Record<string, string>>, shapes: IconShapes }

/** The same drawing the Vue parts make for an icon name, so each framework port shows the same markup. Other names draw nothing. */
export function drawnEditorIcon(name: string | undefined): DrawnEditorIcon | undefined {
  if (!name) return undefined;
  const path = filledIcons.get(name);
  if (path) return { paint: { fill: "currentColor" }, shapes: [["path", { d: path }]] };
  const shapes = uiSdkIcons[name];
  return shapes ? { paint: lucideStroke, shapes } : undefined;
}
