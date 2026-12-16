import { Button as ButtonPart } from "@ui-sdk/vue/button";
import { type Component, defineComponent, h, inject, type PropType } from "vue";

import { iconComponentKey } from "../internal/icon-component.ts";
import { filledIcons, lucideStroke } from "../internal/icon-shapes.ts";
import { uiSdkIcons } from "./icons.ts";

export function isBuiltInFilledIcon(name: string): boolean {
  return filledIcons.has(name);
}

/** The Lucide and MingCute icons that the parts draw themselves. Other names draw nothing. */
export const DrawnIcon = defineComponent({
  name: "ViteHubDrawnIcon",
  inheritAttrs: false,
  props: { name: { default: "", type: String } },
  setup(props, { attrs }) {
    return () => {
      const path = filledIcons.get(props.name);
      const paint = path ? { fill: "currentColor" } : lucideStroke;
      return h("svg", { ...paint, "aria-hidden": "true", ...attrs, height: "1em", viewBox: "0 0 24 24", width: "1em" },
        path ? h("path", { d: path }) : uiSdkIcons[props.name]?.map(([tag, shape]) => h(tag, shape)));
    };
  },
});

export type IconProps = { name?: string };

/** The icon of the parts: the component of `createViteHubUI({ iconComponent })`, else the drawn Lucide icons. */
export const ViteHubIcon = defineComponent({
  name: "ViteHubIcon",
  inheritAttrs: false,
  props: { name: { default: "", type: String } },
  setup(props, { attrs }) {
    const own = inject(iconComponentKey, undefined);
    return () => h(own ?? DrawnIcon, { "aria-hidden": "true", "data-slot": "icon", ...attrs, name: props.name });
  },
});

/** Reads an attribute that has to be a string. Attributes reach a component untyped. */
export const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

const Button: Component = ButtonPart;

type ButtonColor = "primary" | "secondary" | "success" | "info" | "warning" | "error" | "neutral";
type ButtonVariant = "solid" | "outline" | "soft" | "subtle" | "ghost" | "link";

function buttonVariant(color: ButtonColor, variant: ButtonVariant): string | undefined {
  if (variant === "ghost" || variant === "link") return variant;
  if (color === "error") return "destructive";
  if (variant === "soft" || variant === "subtle") return "soft";
  return variant === "solid" ? "solid" : undefined;
}

/**
 * The internal button adapter for the parts. A part that names its button, such as `data-slot="copy-button"`, finds the
 * name in `data-part`, because `data-slot="button"` is what the kit styles.
 */
export const ViteHubButton = defineComponent({
  name: "ViteHubButton",
  inheritAttrs: false,
  props: {
    color: { default: "primary", type: String as PropType<ButtonColor> },
    disabled: { default: false, type: Boolean },
    external: { default: undefined, type: Boolean },
    icon: { type: String },
    label: { type: String },
    loading: { default: false, type: Boolean },
    size: { default: "md", type: String },
    square: { default: false, type: Boolean },
    to: { type: String },
    trailingIcon: { type: String },
    type: { default: "button", type: String as PropType<"button" | "reset" | "submit"> },
    ui: { type: Object },
    variant: { default: "solid", type: String as PropType<ButtonVariant> },
  },
  setup(props, { attrs, slots }) {
    return () => {
      const shared = {
        ...attrs,
        "aria-busy": props.loading ? "true" : text(attrs["aria-busy"]),
        "data-part": text(attrs["data-slot"]),
        "data-size": props.size,
        "data-slot": "button",
        "data-variant": buttonVariant(props.color, props.variant),
      };
      const leading = props.loading ? "i-lucide-loader-circle" : props.icon;
      const content = () => [
        slots.leading ? slots.leading({}) : leading ? h(ViteHubIcon, { "data-slot": props.loading ? "spinner" : undefined, name: leading }) : null,
        slots.default ? slots.default() : props.label ? h("span", props.label) : null,
        props.trailingIcon ? h(ViteHubIcon, { name: props.trailingIcon }) : null,
      ];
      if (props.to) return h("a", { ...shared, href: props.to }, content());
      return h(Button, { ...shared, disabled: props.disabled || props.loading, type: props.type }, content);
    };
  },
});
