import "../../packages/vite-hub/src/console/runtime/client/styles.css"

import { createApp } from "vue"

import { addConsoleIcons, deferLucideIcons } from "../../packages/vite-hub/src/console/runtime/client/icons.ts"
import Icons from "./icons.vue"

addConsoleIcons()
deferLucideIcons()
createApp(Icons).mount("#app")
