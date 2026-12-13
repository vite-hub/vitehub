import { Button as ButtonPart } from "@ui-sdk/vue/button";
import { type Component, defineComponent, h, inject, type PropType } from "vue";

import { iconComponentKey } from "../internal/icon-component.ts";
import { lucideStroke } from "../internal/icon-shapes.ts";
import { uiSdkIcons } from "./icons.ts";

const filledIcons: Readonly<Record<string, string>> = {
  "i-mingcute-add-line": "M13 13v6c-.036.543-.428 1-1 1s-.964-.457-1-1v-6H5c-.543-.036-1-.428-1-1s.457-.964 1-1h6V5c.036-.543.428-1 1-1s.964.457 1 1v6h6c.543.036 1 .428 1 1s-.457.964-1 1Z",
  "i-mingcute-arrow-up-line": "m11 6.757l-3.95 3.95c-.481.423-1.233.381-1.573-.207c-.235-.407-.139-.867.159-1.207l5.657-5.657c.149-.131.254-.207.448-.259c.36-.096.695.021.966.259l5.657 5.657c.298.34.394.8.159 1.207c-.34.588-1.092.63-1.573.207L13 6.757V20c-.036.543-.428 1-1 1s-.964-.457-1-1Z",
};

export function isBuiltInFilledIcon(name: string): boolean {
  return Object.hasOwn(filledIcons, name);
}

/** The Lucide and MingCute icons that the parts draw themselves. Other names draw nothing. */
export const DrawnIcon = defineComponent({
  name: "ViteHubDrawnIcon",
  inheritAttrs: false,
  props: { name: { default: "", type: String } },
  setup(props, { attrs }) {
    return () => {
      const path = isBuiltInFilledIcon(props.name) ? filledIcons[props.name] : undefined;
      const paint = path ? { fill: "currentColor" } : lucideStroke;
      return h("svg", { ...paint, "aria-hidden": "true", ...attrs, height: "1em", viewBox: "0 0 24 24", width: "1em" },
        path ? h("path", { d: path }) : uiSdkIcons[props.name]?.map(([tag, shape]) => h(tag, shape)));
    };
  },
});

/** The icon of the parts: the component of `createViteHubUI({ iconComponent })`, else the drawn Lucide icons. */
export const ViteHubIcon = defineComponent({
  name: "ViteHubIcon",
  inheritAttrs: false,
  props: { name: { default: "", type: String } },
  setup(props, { attrs }) {
    const own = inject(iconComponentKey, undefined);
    return () => h(own ?? DrawnIcon, { ...attrs, name: props.name });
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
 * The button of the parts, with the props of Nuxt UI's `UButton` that the parts use. A part that names its button, such as `data-slot="copy-button"`, finds the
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
