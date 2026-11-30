import { defineSchedule } from "vite-hub/schedule"

import content from "../content"

export default defineSchedule({
  cron: "* * * * *",
  handler: () => content.publishDue(),
})
