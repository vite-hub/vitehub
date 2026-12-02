import { defineAgent } from "vite-hub/agent"
import { withHarnessHost } from "multi-instance-host"

import { record } from "../oracle"

export default withHarnessHost(defineAgent({ driver: { run: () => "ok" }, runtime: false }), record)
