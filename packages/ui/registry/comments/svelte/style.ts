export function styleText(style: Record<string, string> | undefined): string | undefined {
  return style ? Object.entries(style).map(([key, value]) => `${key.startsWith("--") ? key : key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}: ${value};`).join(" ") : undefined;
}
