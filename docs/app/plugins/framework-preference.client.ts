import { migrateSavedFramework } from "~/utils/framework"

export default defineNuxtPlugin(() => {
  migrateSavedFramework()
})
