import { icons, type ViteHubIconName } from "@vite-hub/icons";

export type ConsolePrimitiveIconName = ViteHubIconName;

function isConsolePrimitiveIconName(value: string): value is ConsolePrimitiveIconName {
  return Object.hasOwn(icons.icons, value);
}

export function resolveConsolePrimitiveIconName(icon: string): ConsolePrimitiveIconName | undefined {
  const name = icon.replace(/^(?:i-vitehub-|vitehub:)/, "");
  return isConsolePrimitiveIconName(name) ? name : undefined;
}

export function consolePrimitiveIconBody(name: ConsolePrimitiveIconName): string {
  return icons.icons[name].body;
}
