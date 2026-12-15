import { Files, Settings } from "@lucide/vue"
import { PrimitiveRail, PrimitiveRailItem } from "@vite-hub/ui/primitive-rail"
import { createApp, h, ref } from "vue"

const narrow = matchMedia("(width < 40rem)")
const drawer = ref(narrow.matches)
narrow.onchange = event => { drawer.value = event.matches }
const open = ref(false)

createApp({
  render: () => [
    h(PrimitiveRail, {
      drawer: drawer.value,
      label: "Sections",
      open: open.value,
      "onUpdate:open": value => { open.value = value },
    }, {
      default: () => h(PrimitiveRailItem, { current: true, label: "Files" }, () => h(Files, { size: 18 })),
      footer: () => h(PrimitiveRailItem, { "aria-haspopup": "menu", label: "Settings" }, () => h(Settings, { size: 18 })),
    }),
    h("main", [
      drawer.value && h("button", { "aria-haspopup": "dialog", onClick: () => { open.value = true } }, "Menu"),
      h("h1", "Files"),
    ]),
  ],
}).mount("#app")
