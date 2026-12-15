/* Load the modal and its controls only when the app switches the rail to a drawer. */
import { X } from "@lucide/vue";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/vue/drawer";
import { defineComponent, h } from "vue";

export default defineComponent({
  name: "PrimitiveRailDrawer",
  props: {
    closeLabel: { required: true, type: String },
    label: { required: true, type: String },
    open: Boolean,
  },
  emits: ["update:open"],
  setup(props, { emit, slots }) {
    return () => h(Drawer, {
      side: "start",
      open: props.open,
      "onUpdate:open": (value: boolean) => emit("update:open", value),
    }, () => [
      h(DrawerBackdrop, { class: "vh-primitive-rail__backdrop" }),
      h(DrawerContent, { class: "vh-primitive-rail__drawer" }, () => [
        h("div", { class: "vh-primitive-rail__bar" }, [
          h(DrawerTitle, null, () => props.label),
          h(DrawerClose, { "aria-label": props.closeLabel }, () => h(X, { size: 18, "aria-hidden": true })),
        ]),
        slots.default?.(),
      ]),
    ]);
  },
});
