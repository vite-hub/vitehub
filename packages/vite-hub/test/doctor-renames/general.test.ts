import { describe, expect, it, vi } from "vitest"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: general", () => {
  it("reports removed paths, renamed exports, and removed options", async () => {
    expect(await codes(noRemovedApis, {
      "server/utils/a.ts": lines(
        "import { runSandboxTask } from \"vite-hub/sandbox-task\"",
        "import { cms } from \"vite-hub/content/presets/cms\"",
        "import { cost, gmail } from \"vite-hub/agent/capabilities\"",
        "import { documents } from \"@vite-hub/content/collections\"",
        "import { useObservability } from \"vite-hub/agent/observability\"",
        "export const tools = [cost(), gmail({ mode: \"draft\" })]",
        "export const pages = documents({ route: id => `/blog/${id}` })",
        "export { runSandboxTask, cms, useObservability }",
      ),
      "server/api/reminders.post.ts": "import { schedules } from \"vite-hub/schedule/runtime\"\nexport const create = () => schedules.create({ target: \"reminder\", cron: \"0 9 * * *\" })\n",
      "src/Chat.vue": "<script setup lang=\"ts\">\nimport { AgentChat, AgentFileTree } from \"@vite-hub/ui\"\n</script>\n",
      "server/api/notes.ts": "import { checkSandboxTask, resolveSandboxTaskRunner, runSandboxTask, type SandboxTaskRunner } from \"vite-hub/sandbox/task\"\nexport { checkSandboxTask, resolveSandboxTaskRunner, runSandboxTask, type SandboxTaskRunner }\n",
    })).toEqual(Array(13).fill("VHUB0033"))
  })

  it("accepts current APIs", async () => {
    expect(await codes(noRemovedApis, {
      "server/utils/a.ts": lines(
        "import { useSandboxTask } from \"vite-hub/sandbox/task\"",
        "import { cmsContentAuthorize } from \"vite-hub/cms/access\"",
        "import { usage, gmail } from \"vite-hub/agent/capabilities\"",
        "import { documents } from \"@vite-hub/content/collections\"",
        "export const tools = [usage(), gmail({ operations: [\"search\", \"read\", \"draft\"] })]",
        "export const pages = documents({ url: page => `/blog/${page.id}` })",
        "export { useSandboxTask, cmsContentAuthorize }",
      ),
      "server/api/reminders.post.ts": "import { useSchedule } from \"vite-hub/schedule\"\nexport const create = () => useSchedule(\"reminder\").start({ cron: \"0 9 * * *\" })\n",
      "src/Chat.vue": "<script setup lang=\"ts\">\nimport { Chat, FileTree } from \"@vite-hub/ui\"\n</script>\n",
      "src/Session.vue": "<script setup lang=\"ts\">\nimport { AgentSession } from \"vite-hub/ui\"\nimport { AgentSession as FromPath } from \"vite-hub/ui/agent-session\"\n</script>\n",
    })).toEqual([])
  })
})
