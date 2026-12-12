import { icons, type ViteHubIconName } from "@vite-hub/icons";
import { commentIconPath } from "@vite-hub/ui";

export type ConsolePrimitiveIconName = ViteHubIconName;

function isConsolePrimitiveIconName(value: string): value is ConsolePrimitiveIconName {
  return Object.hasOwn(icons.icons, value);
}

export function resolveConsolePrimitiveIconName(icon: string): ConsolePrimitiveIconName | undefined {
  const name = icon.replace(/^(?:i-vitehub-|vitehub:)/, "");
  return isConsolePrimitiveIconName(name) ? name : undefined;
}

export function consolePrimitiveIconBody(name: ConsolePrimitiveIconName): string {
  if (name === "comments") return `<path fill="currentColor" d="${commentIconPath()}"/>`;
  return icons.icons[name].body;
}
