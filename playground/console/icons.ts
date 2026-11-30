import "../../packages/vite-hub/src/console/runtime/client/styles.css"
import "virtual:vitehub-console-icons"

import { createApp } from "vue"

import { addViteHubIcons, deferLucideIcons } from "../../packages/vite-hub/src/console/runtime/client/icons.ts"
import Icons from "./icons.vue"

addViteHubIcons()
deferLucideIcons()
createApp(Icons).mount("#app")
