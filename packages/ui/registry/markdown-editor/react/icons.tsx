import { drawnEditorIcon } from "@vite-hub/ui/editor/core";
import { createElement } from "react";

const camel = (attributes: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase()), value]));

export function EditorIcon({ name, bare = false }: { name?: string, bare?: boolean }) {
  const icon = drawnEditorIcon(name);
  if (!icon) return null;
  return (
    <svg {...camel(icon.paint)} aria-hidden="true" data-slot={bare ? undefined : "icon"} height="1em" viewBox="0 0 24 24" width="1em">
      {icon.shapes.map(([tag, shape], index) => createElement(tag, { ...camel(shape), key: index }))}
    </svg>
  );
}
