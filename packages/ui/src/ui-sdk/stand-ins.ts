import { Button as ButtonPart } from "@ui-sdk/vue/button";
import { type Component, defineComponent, getCurrentInstance, h, inject, type PropType } from "vue";

import { lucideStroke } from "../internal/icon-shapes.ts";
import { uiComponentsKey } from "../internal/ui-components.ts";
import { uiSdkIcons } from "./icons.ts";

/** Draws the Lucide icons that the parts use, from shapes in the bundle. Another name draws an empty icon. */
export const UIcon = defineComponent({
  name: "UIcon",
  inheritAttrs: false,
  props: { name: { default: "", type: String } },
  setup(props, { attrs }) {
    return () => h("svg", { ...lucideStroke, "aria-hidden": "true", ...attrs, height: "1em", viewBox: "0 0 24 24", width: "1em" }, uiSdkIcons[props.name]?.map(([tag, shape]) => h(tag, shape)));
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
 * Nuxt UI's `UButton` as the parts use it. A part that names its button, such as `data-slot="copy-button"`, finds the
 * name in `data-part`, because `data-slot="button"` is what the kit styles.
 */
export const UButton = defineComponent({
  name: "UButton",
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
    const UIcon = useStandIn("UIcon");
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
        slots.leading ? slots.leading({}) : leading ? h(UIcon, { "data-slot": props.loading ? "spinner" : undefined, name: leading }) : null,
        slots.default ? slots.default() : props.label ? h("span", props.label) : null,
        props.trailingIcon ? h(UIcon, { name: props.trailingIcon }) : null,
      ];
      if (props.to) return h("a", { ...shared, href: props.to }, content());
      return h(Button, { ...shared, disabled: props.disabled || props.loading, type: props.type }, content);
    };
  },
});

const standIns = { UButton, UIcon };

/** The component that the editor parts render for `name`: the one given to `createViteHubUI({ components })` or registered globally, else the ui-sdk one. */
export function useStandIn(name: keyof typeof standIns): Component {
  return inject(uiComponentsKey, undefined)?.[name] ?? getCurrentInstance()?.appContext.components[name] ?? standIns[name];
}
