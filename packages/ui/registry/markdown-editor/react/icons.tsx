import { Bold, Code, Heading1, Heading2, Heading3, Image, Italic, List, ListOrdered, Minus, Quote, SquareCode, Strikethrough, Type } from "lucide-react";
import type { ComponentType, SVGProps } from "react";

const icons = new Map<string, ComponentType<SVGProps<SVGSVGElement>>>(Object.entries({
  "i-lucide-bold": Bold,
  "i-lucide-code": Code,
  "i-lucide-heading-1": Heading1,
  "i-lucide-heading-2": Heading2,
  "i-lucide-heading-3": Heading3,
  "i-lucide-image": Image,
  "i-lucide-italic": Italic,
  "i-lucide-list": List,
  "i-lucide-list-ordered": ListOrdered,
  "i-lucide-minus": Minus,
  "i-lucide-quote": Quote,
  "i-lucide-square-code": SquareCode,
  "i-lucide-strikethrough": Strikethrough,
  "i-lucide-type": Type,
}));

export function EditorIcon({ name }: { name?: string }) {
  const Icon = name ? icons.get(name) : undefined;
  return Icon ? <Icon aria-hidden="true" data-slot="icon" width="1em" height="1em" /> : null;
}
