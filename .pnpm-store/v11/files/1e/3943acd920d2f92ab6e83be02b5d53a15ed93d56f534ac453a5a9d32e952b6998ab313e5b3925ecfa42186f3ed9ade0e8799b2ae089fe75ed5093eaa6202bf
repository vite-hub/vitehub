// src/components/tabs/tabs-parts.ts
import { itemIconPart } from "../../foundation/lists/item-icon.js";
import "../../foundation/platform/layout.js";
import { bindIndicator } from "../../foundation/selection/indicator.js";
var indicatorVariables = [
  "left",
  "right",
  "top",
  "bottom",
  "width",
  "height"
];
function writeIndicator(el, rect) {
  for (const name of indicatorVariables) {
    if (rect) {
      el.style.setProperty(`--active-tab-${name}`, `${rect[name]}px`);
    } else {
      el.style.removeProperty(`--active-tab-${name}`);
    }
  }
  el.toggleAttribute("data-visible", rect !== void 0);
}
var tabsSlot = (definition) => definition;
var tabsItemIcons = /* @__PURE__ */ (() => ({
  slots: {
    "tab-icon": tabsSlot(
      itemIconPart({
        component: "tabs",
        item: '[role="tab"]',
        list: '[role="tablist"]'
      })
    )
  }
}))();
var tabsIndicator = /* @__PURE__ */ (() => ({
  slots: {
    indicator: tabsSlot({
      role: "presentation",
      props: { followHover: "boolean" },
      state: (state, { api }) => ({
        orientation: api.internal.orientation(),
        direction: state.direction
      }),
      attrs: (state, { api }) => ({
        "data-orientation": api.internal.orientation(),
        "data-activation-direction": state.direction
      }),
      bind(el, part) {
        const { api, store } = part;
        let value = store.get().value;
        return bindIndicator({
          followHover: () => !!part.props.followHover,
          list: () => api.internal.listElement() ?? el.parentElement,
          active: () => {
            const { value: value2 } = store.get();
            return value2 === null ? void 0 : api.internal.tabElement(value2);
          },
          itemSelector: '[role="tab"]',
          subscribe(remeasure) {
            const unsubscribe = store.subscribe(() => {
              if (store.get().value === value) {
                return;
              }
              value = store.get().value;
              el.setAttribute(
                "data-activation-direction",
                store.get().direction
              );
              remeasure();
            });
            const offTabsChange = api.internal.onTabsChange(remeasure);
            return () => {
              unsubscribe();
              offTabsChange();
            };
          },
          write: (box) => writeIndicator(el, box)
        });
      }
    })
  }
}))();
export {
  tabsIndicator,
  tabsItemIcons
};
